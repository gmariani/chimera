import { bytesLabel, field } from '../core/bytes';
import type { Field, FormatParser } from '../core/types';

/** Plain text: INI files, mission scripts. DOS-era games used code page 437, which latin1 approximates. */
const parser: FormatParser = {
    parse(data) {
        const { text, encoding } = readText(data);
        const lines = text.split(/\r?\n/);
        return {
            title: 'Text',
            summary: [
                ['Lines', lines.length.toLocaleString('en-US')],
                ['Line endings', text.includes('\r\n') ? 'CRLF (DOS)' : 'LF'],
            ],
            fields: textParts(data, encoding, lines.length),
            preview: { kind: 'text', text, ...(looksLikeXml(text) ? { language: 'xml' as const } : {}) },
            warnings: [],
        };
    },
};

/** The text, and how it's stored. Throws when it isn't text. */
export function readText(data: Uint8Array): { text: string; encoding: string } {
    const utf16 = (data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff);
    if (!utf16) {
        const control = controlShare(data);
        if (control > 0.05) throw new Error(`This isn't text: ${Math.round(control * 100)}% of its first ${bytesLabel(Math.min(data.length, SAMPLE))} are control bytes.`);
    }
    const encoding = utf16 ? (data[0] === 0xff ? 'utf-16le' : 'utf-16be') : isUtf8(data) ? 'utf-8' : 'latin1';
    return { text: new TextDecoder(encoding).decode(data), encoding };
}

/** How each character is stored, in words. */
const ENCODINGS: Record<string, string> = {
    'utf-16le': 'Each character is 2 bytes, the low one first (UTF-16).',
    'utf-16be': 'Each character is 2 bytes, the high one first (UTF-16).',
    'utf-8': 'Each character is 1 to 4 bytes (UTF-8).',
    latin1: 'Each character is one byte. Which letters the bytes over 127 stand for depends on the program that wrote it.',
};

/** The mark some text starts with, the text, and what DOS programs leave after it. */
export function textParts(data: Uint8Array, encoding: string, lines: number): Field[] {
    const wide = encoding.startsWith('utf-16');
    const mark = wide ? 2 : data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf ? 3 : 0;
    let end = data.length;
    // UTF-16's own characters end in zeros, so only one-byte text can have padding told from it.
    if (!wide) while (end > mark && data[end - 1] === 0) end--;
    const zeros = end;
    if (!wide && end > mark && data[end - 1] === 26) end--;
    const ascii = encoding === 'utf-8' && !data.subarray(mark, end).some((v) => v > 127);
    const out: Field[] = [];
    if (mark) out.push(field('Byte order mark', 0, mark, wide ? encoding.toUpperCase() : 'UTF-8', 'Says how the text after it is stored. It isn’t part of the text.', 'BOM'));
    if (end > mark || !data.length)
        out.push(
            field(
                'Text',
                mark,
                end - mark,
                `${lines.toLocaleString('en-US')} ${lines === 1 ? 'line' : 'lines'}, ${bytesLabel(end - mark)}`,
                `What the file says. ${ascii ? 'Each character is one byte (ASCII).' : ENCODINGS[encoding]}`
            )
        );
    if (zeros > end) out.push(field('End of text', end, 1, 'Ctrl-Z', 'Old DOS programs stop reading here, whatever comes after.', undefined, '0x1A'));
    if (data.length > zeros) out.push(field('Padding', zeros, data.length - zeros, bytesLabel(data.length - zeros), 'Zeros after the text: the space set aside for it was longer.'));
    return out;
}

const SAMPLE = 1 << 16;

/** Whether text is XML (or XMP, or an XFA form), by how it starts: after a byte order mark and whitespace, a declaration or a tag. */
export function looksLikeXml(text: string): boolean {
    return /^\uFEFF?\s*<(\?xml\b|\?xpacket\b|!--|[A-Za-z_][\w.:-]*[\s/>])/.test(text.slice(0, 512));
}

/** How much of the start isn't text: control bytes other than tab, line breaks and form feed (DOS text ends in Ctrl-Z, so that's allowed too). */
function controlShare(data: Uint8Array): number {
    // Zeros at the very end are padding (C strings written whole), not part of the text.
    let length = data.length;
    while (length > 0 && data[length - 1] === 0) length--;
    const n = Math.min(length, SAMPLE);
    if (!n) return 0;
    let control = 0;
    for (let i = 0; i < n; i++) {
        const c = data[i];
        if (c < 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12 && c !== 26) control++;
        else if (c === 127) control++;
    }
    return control / n;
}

function isUtf8(data: Uint8Array): boolean {
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(data);
        return true;
    } catch {
        return false;
    }
}

export default parser;
