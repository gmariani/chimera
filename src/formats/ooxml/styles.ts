import type { DocumentStyle } from '../../core/types';
import { child, elements, type XmlNode } from '../../core/xml';

/**
 * How Word's text looks: each property is worked out from the document's defaults, its table's style, its paragraph's,
 * its own character style, and last what's set on the text itself, each style on top of the one it's based on
 * (ECMA-376, part 1, 17.7).
 */

/** What's set at one place: undefined is left to what's under it. */
export interface CharProps {
    font?: string;
    size?: number;
    bold?: boolean;
    italic?: boolean;
    strike?: boolean;
    hidden?: boolean;
    caps?: boolean;
    underline?: DocumentStyle['underline'] | null;
    /** null: whatever shows on what's behind it. */
    color?: string | null;
    back?: string | null;
    raise?: 'up' | 'down' | null;
}

export interface ParaProps {
    align?: 'left' | 'right' | 'center';
    /** The direction it's read in is right to left. */
    rtl?: boolean;
    /** Lengths in points. */
    left?: number;
    right?: number;
    first?: number;
    before?: number;
    after?: number;
    line?: number;
    /** No space between it and its neighbors of the same style. */
    together?: boolean;
    list?: string;
    level?: number;
    background?: string | null;
    border?: { top: boolean; left: boolean; bottom: boolean; right: boolean; thick: boolean; double: boolean };
    tabs?: { at: number; align: 'left' | 'right' | 'center' }[];
}

export interface Style {
    id: string;
    type: string;
    name: string;
    basedOn?: string;
    node: XmlNode;
}

/** A switch's value: on when it's there, unless it says otherwise. */
export const on = (e: XmlNode | undefined): boolean => !!e && !/^(0|false|off)$/.test(e.attributes['w:val'] ?? '');
/** Twentieths of a point, or a length with its unit, in points; nothing past what Word's pages can be. */
export function points(s: string | undefined): number | undefined {
    const m = /^(-?\d{1,7}(?:\.\d{1,6})?)(pt|in|cm|mm|pc|pi)?$/.exec(s ?? '');
    if (!m) return undefined;
    const v = Number(m[1]) * ({ pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pc: 12, pi: 12 }[m[2] ?? ''] ?? 1 / 20);
    return Math.abs(v) <= 3_000 ? v : undefined;
}
export const cssColor = (s: string | undefined): string | undefined => (s && /^[\da-fA-F]{6}$/.test(s) ? `#${s.toLowerCase()}` : undefined);

const HIGHLIGHTS: Record<string, string> = {
    yellow: '#ffff00',
    green: '#00ff00',
    cyan: '#00ffff',
    magenta: '#ff00ff',
    blue: '#0000ff',
    red: '#ff0000',
    darkBlue: '#000080',
    darkCyan: '#008080',
    darkGreen: '#008000',
    darkMagenta: '#800080',
    darkRed: '#800000',
    darkYellow: '#808000',
    darkGray: '#808080',
    lightGray: '#c0c0c0',
    black: '#000000',
    white: '#ffffff',
};

/** The color behind something (w:shd): undefined when it doesn't say, null when it says none. */
export const shading = (e: XmlNode | undefined): string | null | undefined =>
    e ? (e.attributes['w:val'] === 'solid' ? (cssColor(e.attributes['w:color']) ?? null) : (cssColor(e.attributes['w:fill']) ?? null)) : undefined;

/** Whether text with no color of its own shows white on it, as Word has it. */
export const isDark = (css: string | null | undefined): boolean => {
    if (!css) return false;
    const v = parseInt(css.slice(1), 16);
    return (v >> 16) * 0.299 + ((v >> 8) & 255) * 0.587 + (v & 255) * 0.114 < 60;
};

const drawn = (e: XmlNode | undefined) => !!e && !/^(nil|none)$/.test(e.attributes['w:val'] ?? 'none');

/** Layers, each over the one before it: what a layer sets replaces what was there. */
function over<T extends object>(...layers: (T | undefined)[]): T {
    const out = {} as T;
    for (const layer of layers) for (const key in layer) if (layer[key] !== undefined) out[key] = layer[key];
    return out;
}

/** What the styles before the last each switch: Word turns it off again when two of them turn it on. */
const TOGGLES = ['bold', 'italic', 'strike', 'hidden', 'caps'] as const;

export class Styles {
    private readonly byId = new Map<string, Style>();
    private readonly defaults = new Map<string, string>();
    private readonly themeFonts: Record<string, string> = {};
    readonly baseChar: CharProps;
    readonly basePara: ParaProps;
    private readonly charOf = new Map<XmlNode, CharProps>();
    private readonly charChains = new Map<string, CharProps>();
    private readonly paraChains = new Map<string, ParaProps>();

    constructor(root: XmlNode | null, theme: XmlNode | null) {
        const fonts = child(theme, 'a:themeElements', 'a:fontScheme');
        for (const kind of ['major', 'minor']) {
            const face = child(fonts, `a:${kind}Font`, 'a:latin')?.attributes.typeface;
            if (face) this.themeFonts[kind] = face;
        }
        for (const node of elements(root)) {
            const id = node.attributes['w:styleId'];
            if (node.name !== 'w:style' || id === undefined || this.byId.has(id)) continue;
            const type = node.attributes['w:type'] ?? 'paragraph';
            this.byId.set(id, { id, type, name: child(node, 'w:name')?.attributes['w:val'] ?? id, basedOn: child(node, 'w:basedOn')?.attributes['w:val'], node });
            if (/^(1|true|on)$/.test(node.attributes['w:default'] ?? '') && !this.defaults.has(type)) this.defaults.set(type, id);
        }
        const base = child(root, 'w:docDefaults');
        this.baseChar = this.char(child(base, 'w:rPrDefault', 'w:rPr'));
        this.basePara = this.para(child(base, 'w:pPrDefault', 'w:pPr'));
    }

    get(id: string | undefined): Style | undefined {
        return id === undefined ? undefined : this.byId.get(id);
    }
    defaultOf(type: string): string | undefined {
        return this.defaults.get(type);
    }

    /** The list a list style names. */
    listOf(id: string): string | undefined {
        return child(this.byId.get(id)?.node, 'w:pPr', 'w:numPr', 'w:numId')?.attributes['w:val'];
    }

    /** A style and those it's based on, the furthest first. */
    chain(id: string | undefined): Style[] {
        const list: Style[] = [];
        for (let s = this.get(id); s && !list.includes(s) && list.length < 100; s = this.get(s.basedOn)) list.push(s);
        return list.reverse();
    }

    /** A run's own properties (w:rPr). */
    char(rPr: XmlNode | undefined): CharProps {
        if (!rPr) return {};
        const kept = this.charOf.get(rPr);
        if (kept) return kept;
        const p: CharProps = {};
        for (const e of elements(rPr)) {
            const value = e.attributes['w:val'];
            switch (e.name) {
                case 'w:rFonts': {
                    const theme = e.attributes['w:asciiTheme'] ?? e.attributes['w:hAnsiTheme'];
                    const face = (theme && this.themeFonts[theme.startsWith('major') ? 'major' : 'minor']) || (e.attributes['w:ascii'] ?? e.attributes['w:hAnsi']);
                    if (face) p.font = face.slice(0, 100);
                    break;
                }
                case 'w:sz': {
                    const size = Number(value) / 2;
                    if (size > 0 && size <= 1_638) p.size = size;
                    break;
                }
                case 'w:b':
                    p.bold = on(e);
                    break;
                case 'w:i':
                    p.italic = on(e);
                    break;
                case 'w:strike':
                case 'w:dstrike':
                    p.strike = on(e) || (e.name === 'w:dstrike' && p.strike);
                    break;
                case 'w:vanish':
                    p.hidden = on(e);
                    break;
                case 'w:caps':
                    p.caps = on(e);
                    break;
                case 'w:u':
                    p.underline = !value || value === 'none' ? null : /^dbl|double/i.test(value) ? 'double' : /^dot/.test(value) ? 'dotted' : 'single';
                    break;
                case 'w:color':
                    p.color = cssColor(value) ?? null;
                    break;
                case 'w:highlight':
                    p.back = HIGHLIGHTS[value ?? ''] ?? null;
                    break;
                case 'w:shd':
                    p.back ??= shading(e);
                    break;
                case 'w:vertAlign':
                    p.raise = value === 'superscript' ? 'up' : value === 'subscript' ? 'down' : null;
                    break;
            }
        }
        this.charOf.set(rPr, p);
        return p;
    }

    /** What a style and those it's based on set for text. */
    charStyle(id: string | undefined): CharProps {
        if (id === undefined) return {};
        let p = this.charChains.get(id);
        if (!p) this.charChains.set(id, (p = over(...this.chain(id).map((s) => this.char(child(s.node, 'w:rPr'))))));
        return p;
    }

    /** Text's look: the styles it's under (table, paragraph, character), then its own properties. */
    look(styles: CharProps[], own: CharProps): CharProps {
        const p = over(this.baseChar, ...styles);
        for (const key of TOGGLES) if (styles.filter((s) => s[key]).length > 1) p[key] = styles.filter((s) => s[key]).length % 2 === 1;
        return over(p, own);
    }

    /** The parts of a table its styles give a look of their own, by which part, the furthest style's first. */
    tableStyle(id: string | undefined): TableStyle {
        const kept = this.tables.get(id);
        if (kept) return kept;
        const chain = this.chain(id);
        const parts = new Map<string, PartLook[]>();
        for (const s of chain) {
            const own = new Map(elements(s.node).flatMap((e): [string, XmlNode][] => (e.name === 'w:tblStylePr' ? [[e.attributes['w:type'] ?? '', e]] : [])));
            for (const [type, e] of own) parts.set(type, [...(parts.get(type) ?? []), { char: this.char(child(e, 'w:rPr')), fill: shading(child(e, 'w:tcPr', 'w:shd')) }]);
        }
        const style: TableStyle = {
            parts,
            char: over(...chain.map((s) => this.char(child(s.node, 'w:rPr')))),
            para: over(...chain.map((s) => this.para(child(s.node, 'w:pPr')))),
            lines: chain.some((s) => hasLines(child(s.node, 'w:tblPr', 'w:tblBorders'))),
            fill: chain.map((s) => shading(child(s.node, 'w:tcPr', 'w:shd'))).findLast((v) => v !== undefined),
        };
        this.tables.set(id, style);
        return style;
    }
    private readonly tables = new Map<string | undefined, TableStyle>();

    para(pPr: XmlNode | undefined): ParaProps {
        const p: ParaProps = {};
        for (const e of elements(pPr)) {
            const a = e.attributes;
            switch (e.name) {
                case 'w:jc':
                    p.align = a['w:val'] === 'center' ? 'center' : /^(right|end)$/.test(a['w:val'] ?? '') ? 'right' : 'left';
                    break;
                case 'w:bidi':
                    p.rtl = on(e);
                    break;
                case 'w:ind': {
                    p.left = points(a['w:left'] ?? a['w:start']);
                    p.right = points(a['w:right'] ?? a['w:end']);
                    const hanging = points(a['w:hanging']);
                    p.first = hanging !== undefined ? -hanging : points(a['w:firstLine']);
                    break;
                }
                case 'w:spacing': {
                    p.before = /^(1|true|on)$/.test(a['w:beforeAutospacing'] ?? '') ? 14 : points(a['w:before']);
                    p.after = /^(1|true|on)$/.test(a['w:afterAutospacing'] ?? '') ? 14 : points(a['w:after']);
                    const line = points(a['w:line']);
                    if (line && line > 0) p.line = a['w:lineRule'] === 'exact' ? -line : a['w:lineRule'] === 'atLeast' ? line : undefined;
                    break;
                }
                case 'w:contextualSpacing':
                    p.together = on(e);
                    break;
                case 'w:shd':
                    p.background = shading(e);
                    break;
                case 'w:numPr': {
                    p.list = child(e, 'w:numId')?.attributes['w:val'];
                    const level = Number(child(e, 'w:ilvl')?.attributes['w:val'] ?? NaN);
                    if (level >= 0 && level < 9) p.level = Math.floor(level);
                    break;
                }
                case 'w:pBdr': {
                    const sides = ['top', 'left', 'bottom', 'right'].map((s) => child(e, `w:${s}`));
                    const [top, left, bottom, right] = sides.map(drawn);
                    const line = sides.find(drawn);
                    if (line) p.border = { top, left, bottom, right, thick: Number(line.attributes['w:sz']) >= 12, double: line.attributes['w:val'] === 'double' };
                    break;
                }
                case 'w:tabs':
                    p.tabs = elements(e)
                        .slice(0, 100)
                        .flatMap((t) => {
                            const at = points(t.attributes['w:pos']);
                            const kind = t.attributes['w:val'] ?? '';
                            return at === undefined || kind === 'clear' || kind === 'bar'
                                ? []
                                : [{ at, align: kind === 'center' ? ('center' as const) : /^(right|end|decimal)$/.test(kind) ? ('right' as const) : ('left' as const) }];
                        });
                    break;
            }
        }
        return p;
    }

    paraStyle(id: string | undefined): ParaProps {
        if (id === undefined) return {};
        let p = this.paraChains.get(id);
        if (!p) this.paraChains.set(id, (p = over(...this.chain(id).map((s) => this.para(child(s.node, 'w:pPr'))))));
        return p;
    }
}

/** What a table's style says, with the styles it's based on: worked out once, however many tables use it. */
interface TableStyle extends PartLook {
    parts: Map<string, PartLook[]>;
    para: ParaProps;
    lines: boolean;
}
interface PartLook {
    char: CharProps;
    fill: string | null | undefined;
}

/** A table's style, for the parts of it with a look of their own: its first row, its banded rows. */
export interface TableLook {
    lines: boolean;
    para: ParaProps;
    char(place: CellPlace): CharProps;
    fill(place: CellPlace): string | null | undefined;
}
export interface CellPlace {
    firstRow: boolean;
    lastRow: boolean;
    firstColumn: boolean;
    lastColumn: boolean;
    row: number;
}

/** Whether a table's or a cell's borders draw any line. */
export const hasLines = (borders: XmlNode | undefined): boolean => elements(borders).some(drawn);

export function tableLook(styles: Styles, tblPr: XmlNode | undefined): TableLook {
    const style = styles.tableStyle(child(tblPr, 'w:tblStyle')?.attributes['w:val'] ?? styles.defaultOf('table'));
    const shown = child(tblPr, 'w:tblLook')?.attributes ?? {};
    const bits = parseInt(shown['w:val'] ?? '0', 16) || 0;
    const flag = (name: string, bit: number) => (shown[`w:${name}`] === undefined ? !!(bits & bit) : /^(1|true|on)$/.test(shown[`w:${name}`]));
    const uses = { firstRow: flag('firstRow', 0x20), lastRow: flag('lastRow', 0x40), firstColumn: flag('firstColumn', 0x80), lastColumn: flag('lastColumn', 0x100), bands: !flag('noHBand', 0x200) };
    const { parts } = style;
    const applying = (p: CellPlace) => [
        ...(uses.bands ? (parts.get((p.row - (uses.firstRow ? 1 : 0)) % 2 === 0 ? 'band1Horz' : 'band2Horz') ?? []) : []),
        ...(uses.lastColumn && p.lastColumn ? (parts.get('lastCol') ?? []) : []),
        ...(uses.firstColumn && p.firstColumn ? (parts.get('firstCol') ?? []) : []),
        ...(uses.lastRow && p.lastRow ? (parts.get('lastRow') ?? []) : []),
        ...(uses.firstRow && p.firstRow ? (parts.get('firstRow') ?? []) : []),
    ];
    const borders = child(tblPr, 'w:tblBorders');
    return {
        lines: borders ? hasLines(borders) : style.lines,
        para: style.para,
        char: (place) => over(style.char, ...applying(place).map((e) => e.char)),
        fill: (place) => applying(place).findLast((e) => e.fill !== undefined)?.fill ?? style.fill,
    };
}

export { over };
