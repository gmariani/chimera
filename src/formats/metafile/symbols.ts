import { SYMBOL_FONT } from '../rtf/symbol-font';

/**
 * Symbol fonts, whose characters stand where other fonts keep letters: "J" in Wingdings is a smiling face. They're given
 * here as the characters Unicode has for them, so they show without the font. Symbol's come from Unicode's own table;
 * Wingdings' and Webdings' are the ones documents use (bullets, boxes, arrows), as Unicode 7 gave them characters.
 *
 * Equation Editor and MathType draw with fonts of their own, "MT Extra" and "Fences". No published table of them was
 * found: these were worked out from the equations of real files, and a code no file showed stays as it is.
 */
const from = (first: number, characters: string): [number, string][] => Array.from(characters, (c, i): [number, string] => [first + i, c]);

/** Symbol's pieces of large brackets, and its second set of marks. */
const PIECES: [number, string][] = [[0xbd, '⏐'], [0xbe, '⎯'], ...from(0xd2, '®©™'), ...from(0xe2, '®©™'), ...from(0xe6, '⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪'), [0xf4, '⎮'], ...from(0xf6, '⎞⎟⎠⎤⎥⎦⎫⎬⎭')];
const SYMBOL = new Map<number, string>([...PIECES, ...Object.entries(SYMBOL_FONT).map(([code, u]): [number, string] => [Number(code), String.fromCharCode(u)])]);
const FONTS: Record<string, Map<number, string>> = {
    symbol: SYMBOL,
    // The same characters in the same places.
    'euclid symbol': SYMBOL,
    'mt symbol': SYMBOL,
    wingdings: new Map([
        [0x22, '✂'],
        [0x28, '☎'],
        [0x2a, '✉'],
        ...from(0x45, '☜☞'),
        [0x4a, '☺'],
        [0x4c, '☹'],
        ...from(0x6c, '●❍■□◻❑❒⬧⧫◆❖⬥⌧'),
        [0x9f, '•'],
        [0xa1, '○'],
        ...from(0xa7, '▪◻'),
        [0xd8, '➢'],
        ...from(0xdf, '←→↑↓↖↗↙↘'),
        [0xe8, '➔'],
        ...from(0xef, '⇦⇨⇧⇩'),
        ...from(0xfb, '✗✔☒☑'),
    ]),
    webdings: new Map([
        [0x61, '✔'],
        [0x63, '□'],
        [0x67, '■'],
        [0x6e, '●'],
    ]),
    'mt extra': new Map([[0x24, 'ˆ'], ...from(0x4b, '…⋯⋮'), [0x4f, '⋱']]),
    // Brackets in sizes, and the pieces of large square ones.
    fences: new Map([...from(0x4c, '⎡⎢⎣⎤⎥⎦'), [0x61, '('], [0x63, '('], [0x66, ')'], [0x68, ')'], [0x6e, '{'], [0x73, '}'], [0x7a, '∫']]),
};

/** Whether a font's codes are its own, by its name. */
export const isSymbolFont = (face: string) => Object.hasOwn(FONTS, face.toLowerCase());

/** Text in a symbol font as the characters it shows, one for each. Windows keeps their codes as they are, or from U+F000 on. Other fonts' stays as it is. */
export function symbolText(text: string, face: string): string {
    const font = isSymbolFont(face) ? FONTS[face.toLowerCase()] : undefined;
    return Array.from({ length: text.length }, (_, i) => {
        const code = text.charCodeAt(i);
        const own = code >= 0xf000 && code < 0xf100 ? code - 0xf000 : code;
        return font?.get(own) ?? (font ? String.fromCharCode(own) : text[i]);
    }).join('');
}
