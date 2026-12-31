import type { DrawingParagraph, DrawingRun } from '../../core/types';
import { child, descendants, elements, textIn, type XmlNode } from '../../core/xml';
import { isSymbolFont, symbolText } from '../metafile/symbols';
import { type Color, colorIn, css } from './colors';
import { numberText } from './numbering';

/**
 * A slide's text: paragraphs of runs in DrawingML (a:p, a:r), each looking as a pile of styles says, the nearest last:
 * the presentation's, the master's for its kind of text, its placeholder's on the master and on the layout, the shape's,
 * and its own. Each style has nine levels, for lists inside lists.
 *
 * ECMA-376 part 1, 21.1.2, "Text".
 */

const LEVELS = 9;
/** Hundredths of a point, and English Metric Units, to points. */
const POINT = 100;
export const EMU = 12_700;
/** Characters laid out on one slide; the rest is in the text beneath. */
const MOST_TEXT = 100_000;
const MOST_RUNS = 20_000;
/** Things one style says; there are some twenty it can. */
const MOST_PARTS = 50;

/** A look being put together: what each style that said something said last. */
interface RunLook {
    attributes: Record<string, string>;
    /** Its fill, its outline, its fonts, by element. */
    parts: Record<string, XmlNode>;
}
interface ParagraphLook extends RunLook {
    run: RunLook;
}

const FILLS = new Set(['a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill']);
/** Which of several an element takes the place of: a paragraph has one bullet, one bullet color. */
function slot(name: string): string {
    if (FILLS.has(name)) return 'fill';
    if (name === 'a:buNone' || name === 'a:buChar' || name === 'a:buAutoNum' || name === 'a:buBlip') return 'bullet';
    if (name.startsWith('a:buClr')) return 'bulletColor';
    if (name.startsWith('a:buSz')) return 'bulletSize';
    if (name.startsWith('a:buFont')) return 'bulletFont';
    return name;
}

function over(base: RunLook, node: XmlNode | undefined): RunLook {
    if (!node) return base;
    const parts = { ...base.parts };
    for (const e of elements(node).slice(0, MOST_PARTS)) if (e.name !== 'a:defRPr') parts[slot(e.name)] = e;
    return { attributes: { ...base.attributes, ...node.attributes }, parts };
}
const overParagraph = (base: ParagraphLook, node: XmlNode | undefined): ParagraphLook => (node ? { ...over(base, node), run: over(base.run, child(node, 'a:defRPr')) } : base);

const PLAIN: ParagraphLook = { attributes: {}, parts: {}, run: { attributes: {}, parts: {} } };

/** The styles a text goes by, the nearest last, worked out for each level it uses. */
export class TextStyles {
    private readonly levels: (ParagraphLook | undefined)[] = new Array(LEVELS);
    /** `color`: what a shape's style says its text is, over the styles that came before it at `after`. */
    constructor(
        private readonly lists: readonly (XmlNode | undefined)[],
        private readonly run?: { after: number; attributes: Record<string, string>; parts: Record<string, XmlNode> }
    ) {}

    level(at: number): ParagraphLook {
        at = at >= 0 && at < LEVELS ? Math.trunc(at) : 0;
        let look = this.levels[at];
        if (look) return look;
        look = PLAIN;
        for (const [i, list] of this.lists.entries()) {
            look = overParagraph(overParagraph(look, child(list, 'a:defPPr')), child(list, `a:lvl${at + 1}pPr`));
            if (this.run && i + 1 === this.run.after) look = { ...look, run: { attributes: { ...look.run.attributes, ...this.run.attributes }, parts: { ...look.run.parts, ...this.run.parts } } };
        }
        return (this.levels[at] = look);
    }
}

export interface TextContext {
    color(e: XmlNode | undefined): Color | null;
    font(face: string | undefined): string | undefined;
    /** The color links are. */
    link: string;
    /** The text's usual color. */
    plain: string;
    slideNumber: number;
    /** Characters and runs left to lay out on this slide. */
    room: { characters: number; runs: number };
}
export const textRoom = () => ({ characters: MOST_TEXT, runs: MOST_RUNS });

const yes = (s: string | undefined) => /^(1|true|on)$/.test(s ?? '');
/** A percentage as a share of 1: 50000, or 50% in strict files. */
export function percent(s: string | undefined, otherwise: number): number {
    if (s === undefined) return otherwise;
    const v = s.endsWith('%') ? parseFloat(s) / 100 : Number(s) / 100_000;
    return Number.isFinite(v) ? v : otherwise;
}
const number = (s: string | undefined, otherwise = 0) => {
    const v = Number(s);
    return s !== undefined && Number.isFinite(v) ? v : otherwise;
};
const between = (v: number, least: number, most: number) => Math.max(least, Math.min(most, v));

/** How a numbered list's numbers are written, by the scheme's name: "arabicPeriod" is 1. 2. 3. */
function autoNumber(scheme: string, v: number): string {
    const format = scheme.startsWith('alphaUc')
        ? 'upperLetter'
        : scheme.startsWith('alphaLc')
          ? 'lowerLetter'
          : scheme.startsWith('romanUc')
            ? 'upperRoman'
            : scheme.startsWith('romanLc')
              ? 'lowerRoman'
              : 'decimal';
    if (scheme.startsWith('circleNum') && v >= 1 && v <= 20) return String.fromCharCode(0x2460 + v - 1);
    const s = numberText(v, format);
    return scheme.endsWith('ParenBoth') ? `(${s})` : scheme.endsWith('ParenR') ? `${s})` : scheme.endsWith('Plain') ? s : `${s}.`;
}

const lineOf = (e: XmlNode | undefined): { points?: number; times?: number } => {
    const inside = elements(e)[0];
    if (inside?.name === 'a:spcPts') return { points: between(number(inside.attributes.val) / POINT, 0, 1_584) };
    if (inside?.name === 'a:spcPct') return { times: between(percent(inside.attributes.val, 1), 0, 20) };
    return {};
};

/** `scale`: how much PowerPoint has shrunk the text to fit, and `tighter` how much it's taken from between the lines. */
export function paragraphs(body: XmlNode | undefined, styles: TextStyles, c: TextContext, scale = 1, tighter = 0): DrawingParagraph[] {
    const out: DrawingParagraph[] = [];
    /** Where each level's numbers have come to. */
    const counts: { scheme: string; value: number }[] = [];
    for (const p of elements(body)) {
        if (p.name !== 'a:p' || c.room.runs-- <= 0) continue;
        const own = child(p, 'a:pPr');
        const level = between(number(own?.attributes.lvl), 0, LEVELS - 1);
        const look = overParagraph(styles.level(level), own);
        const a = look.attributes;
        const run = (node: XmlNode | undefined, text: string, link = false): DrawingRun => {
            const l = over(look.run, node);
            const at = l.attributes;
            const fill = l.parts.fill;
            // Text with no fill can still have an outline.
            const paint = fill?.name === 'a:noFill' ? (colorIn(child(l.parts['a:ln'], 'a:solidFill')) ?? null) : fill?.name === 'a:gradFill' ? middle(fill) : colorIn(fill);
            const color = paint ? c.color(paint) : null;
            const raise = percent(at.baseline, 0);
            const highlight = c.color(colorIn(l.parts['a:highlight']));
            const face = c.font(l.parts['a:latin']?.attributes.typeface);
            const symbol = l.parts['a:sym']?.attributes.typeface;
            const font = symbol && /[\uf000-\uf0ff]/.test(text) ? symbol : face;
            return {
                text: at.cap === 'all' || at.cap === 'small' ? text.toUpperCase() : font && isSymbolFont(font) ? symbolText(text, font) : text,
                size: between(number(at.sz, 1_800) / POINT, 1, 4_000) * scale * (at.cap === 'small' ? 0.8 : 1),
                ...(font && !isSymbolFont(font) ? { face: font } : {}),
                ...(yes(at.b) ? { bold: true } : {}),
                ...(yes(at.i) ? { italic: true } : {}),
                ...((at.u ?? 'none') !== 'none' || link ? { underline: true } : {}),
                ...((at.strike ?? 'noStrike') !== 'noStrike' ? { strike: true } : {}),
                ...(raise ? { raise: between(raise, -1, 1) } : {}),
                ...(number(at.spc) ? { space: between((number(at.spc) / POINT) * scale, -100, 100) } : {}),
                color: link ? c.link : fill?.name === 'a:noFill' && !color ? 'transparent' : color ? css(color) : c.plain,
                ...(highlight ? { back: css(highlight) } : {}),
            };
        };
        const runs: DrawingRun[] = [];
        let first: XmlNode | undefined;
        for (const e of elements(p)) {
            if (c.room.runs <= 0 || c.room.characters <= 0) break;
            const props = child(e, 'a:rPr');
            let text: string;
            if (e.name === 'a:r') text = textIn(child(e, 'a:t'));
            else if (e.name === 'a:br') text = '\n';
            else if (e.name === 'a:fld') text = (e.attributes.type ?? '').toLowerCase() === 'slidenum' ? String(c.slideNumber) : textIn(child(e, 'a:t'));
            else if (e.name === 'mc:AlternateContent' || e.name === 'a14:m') text = mathText(e);
            else continue;
            first ??= props;
            c.room.runs--;
            text = text.slice(0, c.room.characters);
            c.room.characters -= text.length;
            // A tab or an end of line inside the text is one; other control characters show as nothing.
            text = text.replace(/\r\n?|\v/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '');
            if (text) runs.push(run(props, text, !!child(props, 'a:hlinkClick') && !child(props, 'a:hlinkClick', 'a:extLst')));
        }
        const empty = !runs.some((r) => r.text !== '\n');
        if (!runs.length) runs.push(run(child(p, 'a:endParaRPr'), ''));
        const size = Math.max(...runs.slice(0, 50).map((r) => r.size));

        const spacing = lineOf(look.parts['a:lnSpc']);
        const space = (e: XmlNode | undefined) => {
            const s = lineOf(e);
            return s.points !== undefined ? s.points * scale : (s.times ?? 0) * size * 1.2;
        };
        const paragraph: DrawingParagraph = { runs };
        const align = a.algn;
        if (align === 'ctr') paragraph.align = 'center';
        else if (align === 'r') paragraph.align = 'right';
        else if (align === 'just' || align === 'justLow' || align === 'dist') paragraph.align = 'justify';
        if (yes(a.rtl)) paragraph.rtl = true;
        const edge = (s: string | undefined) => between(number(s) / EMU, -4_000, 4_000);
        if (edge(a.marL)) paragraph.left = edge(a.marL);
        if (edge(a.marR)) paragraph.right = edge(a.marR);
        if (edge(a.indent)) paragraph.first = edge(a.indent);
        const before = space(look.parts['a:spcBef']);
        const after = space(look.parts['a:spcAft']);
        if (before) paragraph.before = before;
        if (after) paragraph.after = after;
        if (spacing.points !== undefined) paragraph.lines = { exact: spacing.points * scale };
        else if (Math.abs((spacing.times ?? 1) - tighter - 1) > 0.001) paragraph.lines = { times: Math.max(0.1, (spacing.times ?? 1) - tighter) };
        if (number(a.defTabSz)) paragraph.tabEvery = Math.max(1, edge(a.defTabSz));
        const tabs = elements(look.parts['a:tabLst'])
            .slice(0, 100)
            .map((t) => ({
                at: edge(t.attributes.pos),
                align: t.attributes.algn === 'ctr' ? ('center' as const) : t.attributes.algn === 'r' || t.attributes.algn === 'dec' ? ('right' as const) : ('left' as const),
            }));
        if (tabs.length) paragraph.tabs = tabs;

        const bullet = look.parts.bullet;
        const depth = level + 1;
        if (bullet?.name === 'a:buAutoNum' && !empty) {
            const scheme = bullet.attributes.type ?? 'arabicPeriod';
            const count = counts[level];
            counts.length = Math.min(counts.length, depth);
            const start = between(number(bullet.attributes.startAt, 1), 1, 32_767);
            counts[level] = count?.scheme === `${scheme} ${start}` ? { ...count, value: count.value + 1 } : { scheme: `${scheme} ${start}`, value: start };
        } else if (!empty) counts.length = Math.min(counts.length, level);
        if (bullet && bullet.name !== 'a:buNone' && !empty) {
            // It looks as the first of the text does, but for what's said of the bullet itself.
            const mark = run(first, '');
            delete mark.underline;
            delete mark.strike;
            delete mark.raise;
            delete mark.back;
            const font = look.parts.bulletFont?.name === 'a:buFont' ? c.font(look.parts.bulletFont.attributes.typeface) : undefined;
            mark.text =
                bullet.name === 'a:buAutoNum'
                    ? autoNumber(bullet.attributes.type ?? 'arabicPeriod', counts[level].value)
                    : bullet.name === 'a:buBlip'
                      ? '•'
                      : (Array.from(bullet.attributes.char ?? '')[0] ?? '•');
            if (font && isSymbolFont(font)) mark.text = symbolText(mark.text, font);
            else if (font) mark.face = font;
            mark.text = mark.text.replace(/[\uf000-\uf0ff]/g, '•');
            const color = look.parts.bulletColor?.name === 'a:buClr' ? c.color(colorIn(look.parts.bulletColor)) : null;
            if (color) mark.color = css(color);
            else if (mark.color === c.link) mark.color = run(undefined, '').color;
            const sized = look.parts.bulletSize;
            if (sized?.name === 'a:buSzPct') mark.size *= between(percent(sized.attributes.val, 1), 0.25, 4);
            else if (sized?.name === 'a:buSzPts') mark.size = between(number(sized.attributes.val, 1_800) / POINT, 1, 4_000) * scale;
            paragraph.bullet = mark;
        }
        out.push(paragraph);
    }
    return out;
}

/** The color halfway through a gradient, for what's drawn in one color. */
function middle(fill: XmlNode): XmlNode | undefined {
    const stops = elements(child(fill, 'a:gsLst'));
    return colorIn(stops[Math.floor(stops.length / 2)]);
}

/** An equation as its characters, one after another. */
function mathText(node: XmlNode): string {
    let out = '';
    for (const e of descendants(node.name === 'mc:AlternateContent' ? child(node, 'mc:Choice') : node)) if (e.name === 'm:t' || e.name === 'a:t') out += textIn(e);
    return out;
}

/** What a text says, a line for each paragraph. */
export function plainText(body: XmlNode | undefined, slideNumber?: number): string[] {
    const lines: string[] = [];
    for (const p of elements(body)) {
        if (p.name !== 'a:p') continue;
        let line = '';
        for (const e of elements(p)) {
            if (e.name === 'a:r') line += textIn(child(e, 'a:t'));
            else if (e.name === 'a:br') line += '\n';
            else if (e.name === 'a:fld') line += slideNumber !== undefined && (e.attributes.type ?? '').toLowerCase() === 'slidenum' ? String(slideNumber) : textIn(child(e, 'a:t'));
            else if (e.name === 'mc:AlternateContent' || e.name === 'a14:m') line += mathText(e);
        }
        lines.push(line.replace(/\r\n?|\v/g, '\n').replace(/[^\P{Cc}\n\t]/gu, ''));
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines;
}
