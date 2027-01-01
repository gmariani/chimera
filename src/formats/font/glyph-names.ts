/**
 * The characters glyph names stand for, and Adobe's standard encoding: PostScript fonts (Type 1, CFF), the metrics made
 * for them (AFM) and the PDFs that embed them all call glyphs by name. The encodings are as ISO 32000-1's Annex D has
 * them. The names are the Adobe Glyph List's for the characters those encodings have, with uniXXXX and uXXXX[XX] read
 * as the code points they spell (as the AGL specification says).
 */

/** Adobe's StandardEncoding (Annex D.2) where it isn't ASCII: 0x27 and 0x60 are curly quotes, and the high half is its own. */
const STANDARD_HIGH: Record<number, string> = {
    0x27: '’', 0x60: '‘', 0xa1: '¡', 0xa2: '¢', 0xa3: '£', 0xa4: '⁄', 0xa5: '¥', 0xa6: 'ƒ', 0xa7: '§', 0xa8: '¤', 0xa9: "'", 0xaa: '“', 0xab: '«', 0xac: '‹', 0xad: '›', 0xae: 'ﬁ', 0xaf: 'ﬂ',
    0xb1: '–', 0xb2: '†', 0xb3: '‡', 0xb4: '·', 0xb6: '¶', 0xb7: '•', 0xb8: '‚', 0xb9: '„', 0xba: '”', 0xbb: '»', 0xbc: '…', 0xbd: '‰', 0xbf: '¿',
    0xc1: '`', 0xc2: '´', 0xc3: 'ˆ', 0xc4: '˜', 0xc5: '¯', 0xc6: '˘', 0xc7: '˙', 0xc8: '¨', 0xca: '˚', 0xcb: '¸', 0xcd: '˝', 0xce: '˛', 0xcf: 'ˇ', 0xd0: '—',
    0xe1: 'Æ', 0xe3: 'ª', 0xe8: 'Ł', 0xe9: 'Ø', 0xea: 'Œ', 0xeb: 'º', 0xf1: 'æ', 0xf5: 'ı', 0xf8: 'ł', 0xf9: 'ø', 0xfa: 'œ', 0xfb: 'ß',
}; // prettier-ignore

/** The glyph names of Latin-1's upper half, 0xA0 to 0xFF, in order. */
export const LATIN1_NAMES =
    'space exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis';
/** And ASCII's, 0x20 to 0x7E. */
export const ASCII_NAMES =
    'space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde';
export const OTHER_NAMES: Record<string, string> = {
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
export const NAMES = new Map<string, string>([
    ['ﬁ', 'fi'],
    ['ﬂ', 'fl'],
]);
for (const [g, t] of GLYPHS) if (!NAMES.has(t)) NAMES.set(t, g);

/** What the standard encoding's code stands for, or nothing. */
export const standardText = (code: number): string => STANDARD_HIGH[code] ?? (code >= 0x20 && code < 0x7f ? String.fromCharCode(code) : '');

/** The name the standard encoding gives a code's glyph: what Type 1 and CFF fonts go by themselves. */
export const standardName = (code: number): string | undefined => NAMES.get(standardText(code) || '\0');
