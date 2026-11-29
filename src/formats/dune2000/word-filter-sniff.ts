/** What each byte of NL.CFG is raised by, to keep its words from being read as they are. */
export const SHIFT = 10;

/** Characters an entry is made of, once shifted back: letters, the space, and symbols standing in for letters. */
const ALLOWED = /^[A-Za-z !@#$%^&*()'.-]*$/;

/**
 * Dune 2000's chat word filter (NL.CFG): lines of words and phrases, each byte raised by 10, lines ending in CR LF
 * (left as they are). Every byte must be a line end or, shifted back, a letter, a space or one of the symbols the
 * entries spell with. Ordinary text never passes: its spaces (32) and letters a to f would shift back to control
 * characters and brackets. At least two lines, and some letters, so a few bytes can't pass by chance.
 */
export function wordFilterLines(data: Uint8Array): string[] | null {
    if (data.length < 4) return null;
    let text = '';
    for (const c of data) {
        if (c === 13 || c === 10) text += String.fromCharCode(c);
        else if (c < 32 + SHIFT || c > 126 + SHIFT) return null;
        else text += String.fromCharCode(c - SHIFT);
    }
    const lines = text.split(/\r?\n/);
    if (lines.length < 3 || !lines.every((l) => ALLOWED.test(l)) || !/[A-Za-z]{3}/.test(text)) return null;
    return lines;
}

export const sniffWordFilter = (data: Uint8Array): boolean => wordFilterLines(data) !== null;
