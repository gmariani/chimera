import { child, elements, type XmlNode } from '../../core/xml';
import type { Package } from './package';

/**
 * DrawingML's colors, and the theme they usually come from: a color is a name in the theme ("accent1"), a number, or a
 * name of its own, then changed step by step (lighter, more see-through). Which of the theme's colors a slide's text
 * and background are is up to its master.
 *
 * ECMA-376 part 1, 20.1.2.3 and 20.1.6. How a tint and a shade are worked out (on light, not on the numbers for it)
 * isn't said there; it's as LibreOffice does (oox/source/drawingml/color.cxx), and compared with its pictures.
 */

/** Red, green, blue and how solid, each from 0 to 1. */
export type Color = [r: number, g: number, b: number, a: number];

/** The names CSS and Office share, with their values. */
const NAMED =
    'aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 black 000000 blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff ' +
    'darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkkhaki bdb76b darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 ' +
    'deepskyblue 00bfff dimgray 696969 dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 goldenrod daa520 gray 808080 green 008000 greenyellow adff2f honeydew f0fff0 hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c ' +
    'lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightpink ffb6c1 lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightsteelblue b0c4de lightyellow ffffe0 ' +
    'lime 00ff00 limegreen 32cd32 linen faf0e6 magenta ff00ff maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 ' +
    'moccasin ffe4b5 navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6 purple 800080 ' +
    'red ff0000 rosybrown bc8f8f royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 snow fffafa springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 ' +
    'violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32';
let names: Map<string, string> | undefined;
function named(name: string): string | undefined {
    if (!names) {
        const words = NAMED.split(' ');
        names = new Map();
        for (let i = 0; i < words.length; i += 2) names.set(words[i], words[i + 1]);
    }
    // Office shortens some: dkBlue, ltGray, medPurple.
    return names.get(
        name
            .toLowerCase()
            .replace(/^dk/, 'dark')
            .replace(/^lt/, 'light')
            .replace(/^med(?!ium)/, 'medium')
            .replace('grey', 'gray')
    );
}

export function hexColor(hex: string | undefined): Color | null {
    if (!hex || !/^[\da-f]{6}$/i.test(hex)) return null;
    const v = parseInt(hex, 16);
    return [(v >> 16) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255, 1];
}

const held = (v: number) => (v > 0 ? Math.min(1, v) : 0);

/** As CSS writes it. */
export function css([r, g, b, a]: Color): string {
    const [x, y, z] = [r, g, b].map((v) => Math.round(held(v) * 255));
    return a >= 0.999 ? `#${[x, y, z].map((v) => v.toString(16).padStart(2, '0')).join('')}` : `rgba(${x}, ${y}, ${z}, ${Math.round(held(a) * 1000) / 1000})`;
}

/** Between two colors. */
export const mixed = (a: Color, b: Color, by: number): Color => [0, 1, 2, 3].map((i) => a[i] + (b[i] - a[i]) * by) as Color;

/** Hue (0 to 1), saturation and how light. */
function toHsl([r, g, b]: Color): [number, number, number] {
    const most = Math.max(r, g, b);
    const least = Math.min(r, g, b);
    const l = (most + least) / 2;
    const d = most - least;
    if (!d) return [0, 0, l];
    const s = d / (l > 0.5 ? 2 - most - least : most + least);
    const h = most === r ? (g - b) / d + (g < b ? 6 : 0) : most === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h / 6, s, l];
}
function fromHsl(h: number, s: number, l: number, a: number): Color {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const part = (t: number) => {
        t -= Math.floor(t);
        return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    };
    return [part(h + 1 / 3), part(h), part(h - 1 / 3), a];
}
/** Between the numbers for a color and the light they stand for. */
const toLight = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLight = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/** One step of a color's changes. */
function changed(c: Color, step: string, value: number): Color {
    const by = value / 100_000;
    const rgb = (f: (v: number) => number): Color => [held(f(c[0])), held(f(c[1])), held(f(c[2])), c[3]];
    const hsl = (f: (h: number, s: number, l: number) => [number, number, number]): Color => {
        const [h, s, l] = f(...toHsl(c));
        return fromHsl(h, held(s), held(l), c[3]);
    };
    switch (step) {
        case 'alpha':
            return [c[0], c[1], c[2], held(by)];
        case 'alphaMod':
            return [c[0], c[1], c[2], held(c[3] * by)];
        case 'alphaOff':
            return [c[0], c[1], c[2], held(c[3] + by)];
        case 'lum':
            return hsl((h, s) => [h, s, by]);
        case 'lumMod':
            return hsl((h, s, l) => [h, s, l * by]);
        case 'lumOff':
            return hsl((h, s, l) => [h, s, l + by]);
        case 'sat':
            return hsl((h, _, l) => [h, by, l]);
        case 'satMod':
            return hsl((h, s, l) => [h, s * by, l]);
        case 'satOff':
            return hsl((h, s, l) => [h, s + by, l]);
        case 'hue':
            return hsl((_, s, l) => [value / 21_600_000, s, l]);
        case 'hueMod':
            return hsl((h, s, l) => [h * by, s, l]);
        case 'hueOff':
            return hsl((h, s, l) => [h + value / 21_600_000, s, l]);
        case 'tint':
            return rgb((v) => fromLight(1 - (1 - toLight(v)) * held(by)));
        case 'shade':
            return rgb((v) => fromLight(toLight(v) * held(by)));
        case 'comp':
            return hsl((h, s, l) => [h + 0.5, s, l]);
        case 'inv':
            return rgb((v) => fromLight(1 - toLight(v)));
        case 'gray': {
            const y = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
            return [y, y, y, c[3]];
        }
        case 'gamma':
            return rgb(fromLight);
        case 'invGamma':
            return rgb(toLight);
        case 'red':
        case 'green':
        case 'blue':
        case 'redMod':
        case 'greenMod':
        case 'blueMod':
        case 'redOff':
        case 'greenOff':
        case 'blueOff': {
            const i = step.startsWith('red') ? 0 : step.startsWith('green') ? 1 : 2;
            const out: Color = [...c];
            const v = toLight(c[i]);
            out[i] = fromLight(held(step.endsWith('Mod') ? v * by : step.endsWith('Off') ? v + by : by));
            return out;
        }
    }
    return c;
}

/** Which of the theme's colors each of a slide's is, when nothing says. */
const USUAL: Readonly<Record<string, string>> = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
/** Office 2013's own theme, for a file without one. */
const OFFICE: Record<string, string> = {
    dk1: '000000',
    lt1: 'ffffff',
    dk2: '44546a',
    lt2: 'e7e6e6',
    accent1: '4472c4',
    accent2: 'ed7d31',
    accent3: 'a5a5a5',
    accent4: 'ffc000',
    accent5: '5b9bd5',
    accent6: '70ad47',
    hlink: '0563c1',
    folHlink: '954f72',
};
const SPACES = /^a:(srgbClr|schemeClr|sysClr|prstClr|hslClr|scrgbClr)$/;
/** The steps one color can take; real ones have a few. */
const MOST_STEPS = 20;

export const isColor = (e: XmlNode) => SPACES.test(e.name);
export const colorIn = (node: XmlNode | undefined) => elements(node).find(isColor);

/** The theme's lists of fills and lines: the subtle, the moderate and the intense. */
interface Styles {
    fills: XmlNode[];
    lines: XmlNode[];
    backgrounds: XmlNode[];
}

export class Theme {
    private readonly colors = new Map<string, Color>();
    readonly fonts: Record<string, string> = {};
    readonly styles: Styles = { fills: [], lines: [], backgrounds: [] };

    /** `part` is the theme's; a slide's or a layout's own colors and fonts can take the place of some of it. */
    constructor(
        pkg: Package,
        readonly part: string,
        override?: XmlNode | null
    ) {
        const own = child(pkg.xml(part), 'a:themeElements');
        for (const root of [own, override]) {
            for (const e of elements(child(root, 'a:clrScheme'))) {
                const c = colorIn(e);
                const v = c && this.plain(c);
                if (v) this.colors.set(e.name.slice(2), v);
            }
            const fonts = child(root, 'a:fontScheme');
            for (const [kind, prefix] of [
                ['a:majorFont', '+mj'],
                ['a:minorFont', '+mn'],
            ])
                for (const [script, key] of [
                    ['a:latin', 'lt'],
                    ['a:ea', 'ea'],
                    ['a:cs', 'cs'],
                ]) {
                    const face = child(fonts, kind, script)?.attributes.typeface;
                    if (face) this.fonts[`${prefix}-${key}`] = face;
                }
            const styles = child(root, 'a:fmtScheme');
            if (styles) {
                this.styles.fills = elements(child(styles, 'a:fillStyleLst'));
                this.styles.lines = elements(child(styles, 'a:lnStyleLst'));
                this.styles.backgrounds = elements(child(styles, 'a:bgFillStyleLst'));
            }
        }
    }

    /** A color that doesn't name another. */
    private plain(e: XmlNode): Color | null {
        const a = e.attributes;
        const percent = (s: string | undefined) => held((s?.endsWith('%') ? parseFloat(s) / 100 : Number(s) / 100_000) || 0);
        switch (e.name) {
            case 'a:srgbClr':
                return hexColor(a.val);
            case 'a:sysClr':
                return hexColor(a.lastClr) ?? hexColor(/^window$|highlightText|btnHighlight/i.test(a.val ?? '') ? 'ffffff' : '000000');
            case 'a:prstClr':
                return hexColor(named(a.val ?? ''));
            case 'a:hslClr':
                return fromHsl((Number(a.hue) || 0) / 21_600_000, percent(a.sat), percent(a.lum), 1);
            case 'a:scrgbClr':
                return [fromLight(percent(a.r)), fromLight(percent(a.g)), fromLight(percent(a.b)), 1];
        }
        return null;
    }

    /** `map` is which of the theme's colors the slide's names stand for; `placeholder` the color a style is used with (phClr). */
    color(e: XmlNode | undefined, map: Readonly<Record<string, string>>, placeholder?: Color | null): Color | null {
        if (!e) return null;
        let c: Color | null;
        if (e.name === 'a:schemeClr') {
            const name = e.attributes.val ?? '';
            const own = (Object.hasOwn(map, name) && map[name]) || (Object.hasOwn(USUAL, name) && USUAL[name]) || name;
            c = name === 'phClr' ? (placeholder ?? null) : (this.colors.get(own) ?? hexColor(Object.hasOwn(OFFICE, own) ? OFFICE[own] : undefined));
        } else c = this.plain(e);
        if (!c) return null;
        for (const step of elements(e).slice(0, MOST_STEPS)) {
            const s = step.attributes.val ?? '';
            // Strict files write 50% where the others have 50000.
            const value = s.endsWith('%') ? parseFloat(s) * 1000 : Number(s);
            c = changed(c, step.name.slice(2), Number.isFinite(value) ? value : 0);
        }
        return c;
    }

    /** A font's name, the theme's own for "+mj-lt" and the like. */
    font(face: string | undefined): string | undefined {
        if (!face) return undefined;
        return face.startsWith('+') ? this.fonts[face] : face;
    }
}
