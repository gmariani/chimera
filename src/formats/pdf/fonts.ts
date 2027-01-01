import { collectionText, isCollection } from './collections';
import type { Resolver } from './file';
import { LETTERS, SYMBOLS } from './standard-widths';
import { Dict, Lexer, Name, PdfSyntaxError, Str, Stream, textString, type Value } from './syntax';

/**
 * How a font's codes become text (ISO 32000-1 sections 9.6 to 9.10). A simple font's codes are single bytes, each a
 * glyph by its name (through the font's /Encoding: a base encoding and /Differences); a composite font's codes are
 * one to four bytes (by its CMap), each a CID. Either way, a /ToUnicode CMap (section 9.10.3) says what text each code
 * is, and goes first; without one, a simple font's glyph names say it, and a composite font's CIDs do when they're
 * numbers in one of Adobe's character collections (collections.ts).
 *
 * The base encodings are Annex D's. The glyph names are the Adobe Glyph List's for the characters those encodings
 * have, with uniXXXX and uXXXX[XX] read as the code points they spell (as the AGL specification says).
 */

/** Adobe's StandardEncoding (Annex D.2) where it isn't ASCII: 0x27 and 0x60 are curly quotes, and the high half is its own. */
const STANDARD_HIGH: Record<number, string> = {
    0x27: '’', 0x60: '‘', 0xa1: '¡', 0xa2: '¢', 0xa3: '£', 0xa4: '⁄', 0xa5: '¥', 0xa6: 'ƒ', 0xa7: '§', 0xa8: '¤', 0xa9: "'", 0xaa: '“', 0xab: '«', 0xac: '‹', 0xad: '›', 0xae: 'ﬁ', 0xaf: 'ﬂ',
    0xb1: '–', 0xb2: '†', 0xb3: '‡', 0xb4: '·', 0xb6: '¶', 0xb7: '•', 0xb8: '‚', 0xb9: '„', 0xba: '”', 0xbb: '»', 0xbc: '…', 0xbd: '‰', 0xbf: '¿',
    0xc1: '`', 0xc2: '´', 0xc3: 'ˆ', 0xc4: '˜', 0xc5: '¯', 0xc6: '˘', 0xc7: '˙', 0xc8: '¨', 0xca: '˚', 0xcb: '¸', 0xcd: '˝', 0xce: '˛', 0xcf: 'ˇ', 0xd0: '—',
    0xe1: 'Æ', 0xe3: 'ª', 0xe8: 'Ł', 0xe9: 'Ø', 0xea: 'Œ', 0xeb: 'º', 0xf1: 'æ', 0xf5: 'ı', 0xf8: 'ł', 0xf9: 'ø', 0xfa: 'œ', 0xfb: 'ß',
}; // prettier-ignore

/** The glyph names of Latin-1's upper half, 0xA0 to 0xFF, in order. */
const LATIN1_NAMES =
    'space exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis';
/** And ASCII's, 0x20 to 0x7E. */
const ASCII_NAMES =
    'space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde';
const OTHER_NAMES: Record<string, string> = {
    quoteleft: '‘', quoteright: '’', quotedblleft: '“', quotedblright: '”', quotesinglbase: '‚', quotedblbase: '„', guilsinglleft: '‹', guilsinglright: '›', bullet: '•', endash: '–', emdash: '—',
    dagger: '†', daggerdbl: '‡', ellipsis: '…', perthousand: '‰', fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', florin: 'ƒ', fraction: '⁄', trademark: '™', OE: 'Œ', oe: 'œ', Scaron: 'Š', scaron: 'š',
    Zcaron: 'Ž', zcaron: 'ž', Ydieresis: 'Ÿ', Lslash: 'Ł', lslash: 'ł', dotlessi: 'ı', circumflex: 'ˆ', tilde: '˜', breve: '˘', dotaccent: '˙', ring: '˚', hungarumlaut: '˝', ogonek: '˛', caron: 'ˇ',
    Euro: '€', minus: '−', nbspace: ' ', sfthyphen: '­', periodcentered: '·', middot: '·', Delta: 'Δ', Omega: 'Ω', mu: 'µ', pi: 'π', approxequal: '≈', notequal: '≠', lessequal: '≤',
    greaterequal: '≥', infinity: '∞', partialdiff: '∂', summation: '∑', product: '∏', integral: '∫', radical: '√', lozenge: '◊', apple: '', commaaccent: '', arrowright: '→', arrowleft: '←',
    arrowup: '↑', arrowdown: '↓', checkmark: '✓', copyrightserif: '©', registerserif: '®', trademarkserif: '™',
}; // prettier-ignore

const GLYPHS = new Map<string, string>();
ASCII_NAMES.split(' ').forEach((g, i) => GLYPHS.set(g, String.fromCharCode(0x20 + i)));
LATIN1_NAMES.split(' ').forEach((g, i) => GLYPHS.has(g) || GLYPHS.set(g, String.fromCharCode(0xa0 + i)));
for (const [g, t] of Object.entries(OTHER_NAMES)) GLYPHS.set(g, t);

/** The text a glyph name stands for, or null. */
export function glyphText(name: string): string | null {
    const known = GLYPHS.get(name);
    if (known !== undefined) return known;
    // A suffix after a period is a variant (a.sc, one.oldstyle); underscores join a ligature's parts (f_f_i).
    const base = name.split('.')[0];
    if (base !== name && base) return glyphText(base);
    if (base.includes('_')) {
        const parts = base.split('_').map(glyphText);
        return parts.every((p) => p !== null) ? parts.join('') : null;
    }
    let m = /^uni((?:[0-9A-F]{4})+)$/.exec(base);
    if (m)
        return String.fromCharCode(
            ...m[1]
                .match(/.{4}/g)!
                .map((h) => parseInt(h, 16))
                .filter((c) => c < 0xd800 || c > 0xdfff)
        );
    m = /^u([0-9A-F]{4,6})$/.exec(base);
    if (m) {
        const c = parseInt(m[1], 16);
        return c <= 0x10ffff && (c < 0xd800 || c > 0xdfff) ? String.fromCodePoint(c) : null;
    }
    return null;
}

/** The name of each character's glyph: the first that stands for it, which is the plain one. */
const NAMES = new Map<string, string>([
    ['ﬁ', 'fi'],
    ['ﬂ', 'fl'],
]);
for (const [g, t] of GLYPHS) if (!NAMES.has(t)) NAMES.set(t, g);

/** What the Symbol font's codes stand for (Annex D.5), from 0x20 and from 0xA1. */
const SYMBOL_LOW = ' !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼';
const SYMBOL_HIGH = 'ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪ 〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭';
/** And ZapfDingbats' (Annex D.6): Unicode has them in the same order from U+2700 on, but for those it already had elsewhere. */
const DINGBATS: Record<number, number> = {
    0x25: 0x260e, 0x2a: 0x261b, 0x2b: 0x261e, 0x48: 0x2605, 0x6c: 0x25cf, 0x6e: 0x25a0, 0x73: 0x25b2, 0x74: 0x25bc, 0x75: 0x25c6, 0x77: 0x25d7,
    0xa8: 0x2663, 0xa9: 0x2666, 0xaa: 0x2665, 0xab: 0x2660, 0xd5: 0x2192, 0xd6: 0x2194, 0xd7: 0x2195,
}; // prettier-ignore

function specialEncoding(name: string): string[] | null {
    const base = name.replace(/^[A-Z]{6}\+/, '').toLowerCase();
    const out = new Array<string>(256).fill('');
    if (/^symbol/.test(base)) {
        Array.from(SYMBOL_LOW).forEach((c, i) => (out[0x20 + i] = c));
        // 0xF0 is Apple's logo, which Unicode doesn't have: left as a space.
        Array.from(SYMBOL_HIGH).forEach((c, i) => (out[0xa1 + i] = c));
        out[0xa0] = '€';
        return out;
    }
    if (/^(itc)?zapfdingbats/.test(base)) {
        for (let c = 0x20; c < 0xff; c++) {
            if ((c > 0x7e && c < 0xa1) || c === 0xf0) continue;
            const at = DINGBATS[c] ?? (c >= 0xac && c <= 0xb5 ? 0x2460 + c - 0xac : c < 0x80 ? 0x26e0 + c : 0x26c0 + c);
            out[c] = c === 0x20 ? ' ' : String.fromCodePoint(at);
        }
        return out;
    }
    return null;
}

const embedded = (descriptor: Dict | null) => descriptor !== null && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => descriptor.has(k));

const cp1252 = new TextDecoder('windows-1252');
const macRoman = (() => {
    try {
        return new TextDecoder('macintosh');
    } catch {
        return null;
    }
})();

/** A base encoding's text for each code (Annex D.2): Standard, WinAnsi, MacRoman. Codes they leave out are ''. */
function baseEncoding(name: string): string[] {
    const out = new Array<string>(256).fill('');
    for (let c = 0; c < 256; c++) {
        if (name === 'WinAnsiEncoding') out[c] = c >= 0x20 ? cp1252.decode(Uint8Array.of(c)) : '';
        else if (name === 'MacRomanEncoding') out[c] = c >= 0x20 ? (macRoman ? macRoman.decode(Uint8Array.of(c)) : c < 0x80 ? String.fromCharCode(c) : '') : '';
        else out[c] = STANDARD_HIGH[c] ?? (c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '');
    }
    // WinAnsi puts a bullet at its undefined codes in the upper half (Annex D.2, note 3); the space at 0xA0 is a space.
    if (name === 'WinAnsiEncoding') for (const c of [0x7f, 0x81, 0x8d, 0x8f, 0x90, 0x9d]) out[c] = '•';
    return out;
}

const STANDARD = baseEncoding('StandardEncoding');

/** A ToUnicode or encoding CMap (section 9.7.5): code space ranges, and codes to text or CIDs. */
export class CMap {
    /** Each range of codes: its length in bytes, and its low and high bytes. */
    readonly spaces: { bytes: number; low: number[]; high: number[] }[] = [];
    readonly single = new Map<number, string | number>();
    readonly ranges: { bytes: number; low: number; high: number; to: string | number | (string | number)[] }[] = [];

    /** The code at `at`, and how many bytes it takes. */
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
        const bytes = Math.min(fallback, data.length - at);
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
        return undefined;
    }
}

const utf16 = (bytes: Uint8Array) => {
    let s = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    if (bytes.length === 1) s += String.fromCharCode(bytes[0]);
    return s;
};
const codeOf = (bytes: Uint8Array) => bytes.reduce((v, b) => v * 256 + b, 0);

/** Reads a CMap's text. A CMap is PostScript, but the parts that matter are fixed sections of strings and numbers. */
export function readCMap(data: Uint8Array): CMap {
    const cmap = new CMap();
    const lexer = new Lexer(data, 0, data.length, undefined, -1);
    const stack: Value[] = [];
    let section = '';
    for (let guard = 0; guard < 4_000_000; guard++) {
        let t;
        try {
            t = lexer.next();
        } catch (e) {
            if (!(e instanceof PdfSyntaxError)) throw e;
            lexer.pos++;
            continue;
        }
        if (t.kind === 'end') break;
        if (t.kind === 'value') {
            stack.push(t.value);
            if (stack.length > 1_000_000) stack.length = 0;
            continue;
        }
        if (t.kind === 'mark') continue;
        const word = t.word;
        if (word.startsWith('begin')) {
            section = word;
            stack.length = 0;
            continue;
        }
        if (!word.startsWith('end') || !section) {
            if (word !== 'def') stack.length = 0;
            continue;
        }
        const items = stack.splice(0);
        if (section === 'begincodespacerange')
            for (let i = 0; i + 1 < items.length; i += 2) {
                const [lo, hi] = [items[i], items[i + 1]];
                if (lo instanceof Str && hi instanceof Str && lo.bytes.length === hi.bytes.length && lo.bytes.length >= 1 && lo.bytes.length <= 4)
                    cmap.spaces.push({ bytes: lo.bytes.length, low: [...lo.bytes], high: [...hi.bytes] });
            }
        else if (section === 'beginbfchar' || section === 'begincidchar')
            for (let i = 0; i + 1 < items.length; i += 2) {
                const [src, dst] = [items[i], items[i + 1]];
                if (!(src instanceof Str)) continue;
                cmap.single.set(codeOf(src.bytes), dst instanceof Str ? utf16(dst.bytes) : typeof dst === 'number' ? dst : dst instanceof Name ? (glyphText(dst.value) ?? '') : '');
            }
        else if (section === 'beginbfrange' || section === 'begincidrange')
            for (let i = 0; i + 2 < items.length; i += 3) {
                const [lo, hi, dst] = [items[i], items[i + 1], items[i + 2]];
                if (!(lo instanceof Str) || !(hi instanceof Str)) continue;
                const low = codeOf(lo.bytes);
                const high = codeOf(hi.bytes);
                if (high < low) continue;
                const to = dst instanceof Str ? utf16(dst.bytes) : typeof dst === 'number' ? dst : Array.isArray(dst) ? dst.map((x) => (x instanceof Str ? utf16(x.bytes) : '')) : null;
                if (to !== null && to !== '') cmap.ranges.push({ bytes: lo.bytes.length, low, high, to });
            }
        section = '';
    }
    return cmap;
}

/** A font as text extraction needs it: how to split its strings into codes, each code's text, and how wide each is. */
export interface TextGlyph {
    code: number;
    /** Which glyph of a composite font it is; the code itself in a simple one. */
    cid: number;
    text: string;
    /** In text space units, before the size. */
    width: number;
    space: boolean;
}

export interface TextFont {
    /** Splits a string into codes: each code, its text, and its width. */
    glyphs(bytes: Uint8Array): TextGlyph[];
    /** A simple font's glyph name for each code, and whether the document says it (/Encoding) or only the font can. */
    names: (string | null)[];
    encoded: boolean;
    /** Whether /Differences names this code. */
    differs(code: number): boolean;
    /** How wide a composite font's glyph is, as `glyphs` has it. */
    widthOf(cid: number): number;
    /** A composite font with no way to tell its text: its codes are glyph numbers only. */
    unmapped: boolean;
    vertical: boolean;
}

const cache = new WeakMap<Dict, TextFont>();

/** The glyphs standard-widths.ts has, in its order. */
const WIDTH_NAMES = new Map([...new Set([...ASCII_NAMES.split(' '), ...LATIN1_NAMES.split(' '), ...Object.keys(OTHER_NAMES)])].map((name, i) => [name, i]));

/** The width of each code of a font that doesn't say: one of the standard 14, or as the nearest of them has it. */
function standardWidth(base: string, names: (string | null)[]): (code: number) => number {
    const plain = base.toLowerCase();
    if (/cour|mono/.test(plain)) return () => 600;
    const special = /^symbol/.test(plain) ? SYMBOLS.symbol : /dingbat/.test(plain) ? SYMBOLS.dingbats : null;
    const at = (table: string, i: number) => parseInt(table.slice(i * 2, i * 2 + 2) || '0', 36);
    if (special) return (code) => (code < 32 ? 0 : at(special, code - 32));
    const [bold, italic] = [/bold|black/.test(plain), /ital|obli/.test(plain)];
    const table = /times|roman|serif/.test(plain)
        ? bold
            ? italic
                ? LETTERS.serifBoldItalic
                : LETTERS.serifBold
            : italic
              ? LETTERS.serifItalic
              : LETTERS.serif
        : bold
          ? LETTERS.sansBold
          : LETTERS.sans;
    return (code) => at(table, WIDTH_NAMES.get(names[code] ?? '') ?? -1) || 0;
}

/** The name the standard encoding gives a code's glyph: what Type 1 and CFF fonts go by themselves. */
export const standardName = (code: number): string | undefined => NAMES.get(STANDARD[code] || '\0');

/**
 * The character collection a composite font's CIDs are numbers in ("Japan1"), when it's one Adobe has a table for and
 * the font's CIDs are known: its codes are the CIDs themselves (Identity), or it has a CMap of its own that gives them.
 */
function collectionOf(r: Resolver, font: Dict): string | null {
    const encoding = r.get(font.get('Encoding'));
    const named = encoding instanceof Stream ? r.get(encoding.dict.get('UseCMap')) : encoding;
    if (named instanceof Name ? !named.value.startsWith('Identity') : !(encoding instanceof Stream)) return null;
    const info = r.dict(r.dict(r.array(font.get('DescendantFonts'))[0])?.get('CIDSystemInfo'));
    const [registry, ordering] = ['Registry', 'Ordering'].map((k) => {
        const v = r.get(info?.get(k));
        return v instanceof Str ? textString(v.bytes) : '';
    });
    return isCollection(registry, ordering) ? ordering : null;
}

/** Whether a font in these objects can only be told as text by its collection's table. */
export function needsCollections(r: Resolver, objects: readonly { value: Value }[]): boolean {
    const visit = (v: Value, depth: number): boolean => {
        if (v instanceof Stream) v = v.dict;
        if (depth > 24) return false;
        if (Array.isArray(v)) return v.some((x) => visit(x, depth + 1));
        if (!(v instanceof Dict)) return false;
        if (v.name('Subtype') === 'Type0' && !r.stream(v.get('ToUnicode')) && collectionOf(r, v)) return true;
        return v.entries.some((e) => visit(e.value, depth + 1));
    };
    return objects.some((o) => visit(o.value, 0));
}

export function textFont(r: Resolver, font: Dict, limit: number): TextFont {
    const known = cache.get(font);
    if (known) return known;
    const subtype = font.name('Subtype') ?? '';
    let toUnicode: CMap | null = null;
    const tu = r.stream(font.get('ToUnicode'));
    if (tu) {
        const decoded = r.decode(tu, limit);
        if (!decoded.problem) toUnicode = readCMap(decoded.data);
    }
    let result: TextFont;
    if (subtype === 'Type0') {
        const descendant = r.dict(r.array(font.get('DescendantFonts'))[0]);
        const encoding = r.get(font.get('Encoding'));
        let cmap: CMap | null = null;
        let vertical = false;
        if (encoding instanceof Name) vertical = encoding.value.endsWith('-V');
        else if (encoding instanceof Stream) {
            const decoded = r.decode(encoding, limit);
            if (!decoded.problem) cmap = readCMap(decoded.data);
            vertical = r.number(encoding.dict.get('WMode')) === 1;
        }
        // Widths: /DW, and /W's lists (c [w w …]) and ranges (c1 c2 w), by CID.
        const dw = r.number(descendant?.get('DW')) ?? 1000;
        const widths = new Map<number, number>();
        const ranges: [number, number, number][] = [];
        const w = r.array(descendant?.get('W'));
        for (let i = 0; i < w.length && i < 200_000;) {
            const start = r.number(w[i]);
            const next = r.get(w[i + 1]);
            if (start === null) break;
            if (Array.isArray(next)) {
                next.forEach((x, k) => widths.set(start + k, r.number(x) ?? dw));
                i += 2;
            } else {
                const end = r.number(next);
                const width = r.number(w[i + 2]);
                if (end === null || width === null) break;
                ranges.push([start, end, width]);
                i += 3;
            }
        }
        const widthOf = (cid: number) => widths.get(cid) ?? ranges.find(([a, b]) => cid >= a && cid <= b)?.[2] ?? dw;
        const collection = toUnicode ? null : collectionOf(r, font);
        const characters = collection && collectionText(collection);
        const codeSpace = cmap ?? (toUnicode?.spaces.length ? toUnicode : null);
        result = {
            unmapped: !toUnicode && !characters,
            names: [],
            differs: () => false,
            widthOf: (cid) => widthOf(cid) / 1000,
            encoded: encoding instanceof Name ? encoding.value.startsWith('Identity') : cmap !== null,
            vertical,
            glyphs(bytes) {
                const out: TextGlyph[] = [];
                for (let at = 0; at < bytes.length;) {
                    const { code, bytes: size } = codeSpace ? codeSpace.code(bytes, at, 2) : { code: ((bytes[at] << 8) | (bytes[at + 1] ?? 0)) >>> 0, bytes: 2 };
                    const mapped = cmap?.lookup(code);
                    const cid = typeof mapped === 'number' ? mapped : code;
                    const t = characters ? characters[cid] : toUnicode?.lookup(code);
                    out.push({ code, cid, text: typeof t === 'string' ? t : '', width: widthOf(cid) / 1000, space: size === 1 && code === 32 });
                    at += size;
                }
                return out;
            },
        };
    } else {
        // A simple font: its encoding, then the widths from /FirstChar.
        const encoding = r.get(font.get('Encoding'));
        const descriptor = r.dict(font.get('FontDescriptor'));
        const symbolic = ((r.number(descriptor?.get('Flags')) ?? 0) & 4) !== 0;
        const baseName = encoding instanceof Name ? encoding.value : encoding instanceof Dict ? encoding.name('BaseEncoding') : null;
        const fallback = subtype === 'TrueType' && !symbolic ? 'WinAnsiEncoding' : 'StandardEncoding';
        // Two of the standard fonts aren't letters, and have encodings of their own (Annex D.5 and D.6).
        const differences = new Set<number>();
        const special = !embedded(descriptor) && specialEncoding(font.name('BaseFont') ?? '');
        const table = special || baseEncoding(baseName ?? fallback);
        const names: (string | null)[] = table.map((t) => NAMES.get(t) ?? null);
        if (!baseName && symbolic && !special) for (let c = 0x20; c < 0x100; c++) if (!table[c] && c !== 0x7f) table[c] = String.fromCharCode(c);
        if (encoding instanceof Dict) {
            let code = 0;
            for (const v of r.array(encoding.get('Differences')).slice(0, 4096)) {
                const x = r.get(v);
                if (typeof x === 'number') code = x;
                else if (x instanceof Name && code >= 0 && code < 256) {
                    names[code] = x.value;
                    differences.add(code);
                    table[code++] = glyphText(x.value) ?? '';
                }
            }
        }
        const firstChar = r.number(font.get('FirstChar')) ?? 0;
        const widthList = r.array(font.get('Widths')).map((x) => r.number(x) ?? 0);
        const missing = r.number(descriptor?.get('MissingWidth')) ?? 0;
        const unsaid = widthList.length ? null : standardWidth(font.name('BaseFont') ?? '', names);
        const widthOf = (code: number) => (unsaid ? unsaid(code) : (widthList[code - firstChar] ?? missing));
        // Type 3 glyphs are measured in glyph space, which its /FontMatrix maps to text space.
        const matrix = subtype === 'Type3' ? r.array(font.get('FontMatrix')).map((x) => r.number(x) ?? 0) : null;
        const scale = matrix && matrix.length === 6 ? matrix[0] : 0.001;
        result = {
            unmapped: false,
            names,
            differs: (code) => differences.has(code),
            widthOf: (code) => widthOf(code) * scale,
            encoded: baseName !== null || !symbolic,
            vertical: false,
            glyphs(bytes) {
                return Array.from(bytes, (code) => {
                    const t = toUnicode?.lookup(code);
                    return { code, cid: code, text: typeof t === 'string' ? t : table[code], width: widthOf(code) * scale, space: code === 32 };
                });
            },
        };
    }
    cache.set(font, result);
    return result;
}
