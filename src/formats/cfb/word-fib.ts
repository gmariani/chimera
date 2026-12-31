import { bytesLabel } from '../../core/bytes';
import { type BitPart, FieldReader, h, n, plural } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { FIB_2000, FIB_2002, FIB_2003, FIB_2007, FIB_97, type FibPart, MODIFIED_AFTER } from './word-names';

/**
 * A Word document's File Information Block (FIB), the start of its WordDocument stream: the version, flags, how many
 * characters each part of the text has, and where everything else is, as pairs of an offset and a size.
 *
 * Word 97 and later ([MS-DOC] 2.5.1): a fixed base of 32 bytes, then three lists that say their own lengths (16-bit
 * values, 32-bit values, then the pairs), then the newer versions' own number. Word 6.0 and 95 have the same base,
 * then the counts and pairs at fixed places, all in the WordDocument stream (as LibreOffice's Word importer reads them,
 * sw/source/filter/ww8/ww8scan.cxx; facts only).
 */

export interface FibPair {
    part: FibPart;
    fc: number;
    lcb: number;
}

export interface Fib {
    old: boolean;
    /** The version, by the newest number the FIB has. */
    version: string;
    flags: number;
    fcMin: number;
    fcMac: number;
    /** Characters in the main text. */
    ccpText: number;
    pairs: FibPair[];
    fields: Field[];
    end: number;
}

// prettier-ignore
const LANGUAGES: Record<number, string> = {
    0x0401: 'Arabic', 0x0404: 'Chinese (Traditional)', 0x0405: 'Czech', 0x0406: 'Danish', 0x0407: 'German', 0x0408: 'Greek', 0x0409: 'English (United States)',
    0x040a: 'Spanish (traditional sort)', 0x040b: 'Finnish', 0x040c: 'French', 0x040d: 'Hebrew', 0x040e: 'Hungarian', 0x0410: 'Italian', 0x0411: 'Japanese', 0x0412: 'Korean',
    0x0413: 'Dutch', 0x0414: 'Norwegian (Bokmål)', 0x0415: 'Polish', 0x0416: 'Portuguese (Brazil)', 0x0419: 'Russian', 0x041d: 'Swedish', 0x041f: 'Turkish', 0x0804: 'Chinese (Simplified)',
    0x0807: 'German (Switzerland)', 0x0809: 'English (United Kingdom)', 0x080a: 'Spanish (Mexico)', 0x0816: 'Portuguese (Portugal)', 0x0c07: 'German (Austria)', 0x0c09: 'English (Australia)',
    0x0c0a: 'Spanish', 0x0c0c: 'French (Canada)', 0x1009: 'English (Canada)', 0x0400: 'None',
};
export const language = (v: number) => LANGUAGES[v] ?? `Language ${h(v, 4)}`;

/** The version, by the FIB's nFib: Word 97's, or a later one's from the end of the FIB. */
export function versionOf(nFib: number): string {
    if (nFib === 101) return 'Word 6.0';
    if (nFib === 104) return 'Word 95';
    if (nFib < 106) return 'Word 6.0 or 95';
    return nFib >= 0x0112 ? 'Word 2007 or later' : nFib >= 0x010c ? 'Word 2003' : nFib >= 0x0101 ? 'Word 2002' : nFib >= 0x00d9 ? 'Word 2000' : 'Word 97';
}

/**
 * Which version saved it, from the FIB alone: nFib for Word 6.0 and 95; for later ones, nFibNew at the FIB's end, after
 * the lists that say their own lengths, when the pairs are more than Word 97's 93. An encrypted FIB is plain only to cbMac.
 */
export function fibVersion(word: Uint8Array, unlocked = false): string {
    const u16 = (at: number) => (at + 2 <= word.length ? word[at] | (word[at + 1] << 8) : 0);
    const nFib = u16(2);
    if (u16(0) !== 0xa5ec) return versionOf(nFib);
    // The number that tells the later versions apart is in the part that's encrypted.
    if (u16(0x0a) & 0x100 && !unlocked) return nFib === 193 ? 'Word 97 or later' : versionOf(nFib);
    let at = 32;
    at += 2 + u16(at) * 2;
    at += 2 + u16(at) * 4;
    const pairs = u16(at);
    at += 2 + pairs * 8;
    return pairs > 93 && u16(at) && at + 4 <= word.length ? versionOf(u16(at + 2)) : versionOf(nFib);
}

const FLAGS: BitPart[] = [
    [0, 1, 'Template', 'fDot', 'It’s a template (.dot).'],
    [1, 1, 'Only AutoText', 'fGlsy', 'It holds only AutoText entries.'],
    [2, 1, 'Fast-saved', 'fComplex', 'The last save only added what changed, so the text is in pieces, some of it out of order.'],
    [3, 1, 'Has pictures', 'fHasPic', 'It holds pictures.'],
    [4, 4, 'Fast saves', 'cQuickSaves', 'How many fast saves in a row it had: 15 for 15 or more.'],
    [8, 1, 'Encrypted', 'fEncrypted', 'It’s password protected: what comes after the FIB is encrypted, or obfuscated.'],
    [9, 1, 'Tables in 1Table', 'fWhichTblStm', 'Its tables are in the 1Table stream; otherwise, in 0Table.'],
    [10, 1, 'Opening read-only suggested', 'fReadOnlyRecommended', 'Word suggests opening it read-only.'],
    [11, 1, 'Password to change it', 'fWriteReservation', 'Changing it takes a password.'],
    [12, 1, 'Characters in Unicode', 'fExtChar', 'Its text may be in UTF-16. Always set from Word 97 on.'],
    [13, 1, 'Language settings ignored', 'fLoadOverride', 'Word’s own language settings take the place of the document’s.'],
    [14, 1, 'East Asian', 'fFarEast', 'It was saved by an East Asian version of Word.'],
    [15, 1, 'Obfuscated', 'fObfuscated', 'Encrypted only by a simple XOR, when it’s encrypted.'],
];
const MORE_FLAGS: BitPart[] = [
    [0, 1, 'Saved on a Mac', 'fMac', 'Word for the Mac saved it last. Always 0.'],
    [1, 1, 'Unused', 'fEmptySpecial', 'Ignored.'],
    [2, 1, 'Page settings ignored', 'fLoadOverridePage', 'Word’s own page size and margins take the place of the document’s.'],
    [3, 1, 'Reserved', 'reserved1', 'Ignored.'],
    [4, 1, 'Reserved', 'reserved2', 'Ignored.'],
    [5, 3, 'Unused', 'fSpare0', 'Ignored.'],
];

const COUNTS: [term: string, name: string, note: string][] = [
    ['ccpText', 'Main text’s characters', 'How many characters the main text has. The other parts follow it, in this order.'],
    ['ccpFtn', 'Footnotes’ characters', 'How many characters the footnotes have.'],
    ['ccpHdd', 'Headers’ characters', 'How many characters the headers and footers have.'],
    ['ccpMcr', 'Macros’ characters', 'How many characters Word 6.0’s macros’ text has. Later versions ignore it.'],
    ['ccpAtn', 'Comments’ characters', 'How many characters the comments have.'],
    ['ccpEdn', 'Endnotes’ characters', 'How many characters the endnotes have.'],
    ['ccpTxbx', 'Text boxes’ characters', 'How many characters the text boxes have.'],
    ['ccpHdrTxbx', 'Header text boxes’ characters', 'How many characters the headers’ text boxes have.'],
];

/** Reads the FIB, or null when it isn't one. `unlocked` is for a document that was encrypted, and is decrypted. */
export function readFib(word: Uint8Array, unlocked = false): Fib | null {
    const r = new FieldReader(word, 0);
    const ident = r.u16At(0);
    const nFib = r.u16At(2);
    if (word.length < 0x60 || (ident !== 0xa5ec && ident !== 0xa5dc)) return null;
    const old = ident === 0xa5dc;
    const pairs: FibPair[] = [];
    let version = versionOf(nFib);
    let ccpText = 0;
    r.group(
        'File Information Block',
        'Fib',
        () => {
            r.group('Base', 'FibBase', () => base(r, old), 'The part every version has: the signature, the version and the flags.');
            if (old) ccpText = rest67(r, pairs);
            else {
                const later = rest97(r, pairs, !!(r.u16At(0x0a) & 0x100) && !unlocked);
                ccpText = later.ccpText;
                if (later.nFibNew) version = versionOf(later.nFibNew);
            }
            return version;
        },
        'The document’s header: which version of Word saved it, and where everything else is.'
    );
    return { old, version, flags: r.u16At(0x0a), fcMin: r.u32At(0x18), fcMac: r.u32At(0x1c), ccpText, pairs, fields: r.fields, end: r.at };
}

function base(r: FieldReader, old: boolean): string {
    r.pick('Signature', 'wIdent', 2, { 0xa5ec: 'Word 97 or later', 0xa5dc: 'Word 6.0 or 95' }, 'What every Word document starts with.');
    const nFib = r.u16('Version', 'nFib', {
        note: 'The version of the format. Word 97 and later write 193 here, and their own number at the end of the FIB.',
        show: (v) => `${n(v)}: ${versionOf(v)}`,
    });
    if (old) r.u16('Build', 'nProduct', { note: 'Which build of Word saved it.', hex: true });
    else r.u16('Unused', 'unused', { note: 'Ignored.' });
    r.u16('Language', 'lid', { note: 'The language of the version of Word that saved it.', show: language });
    r.u16('AutoText’s next part', 'pnNext', { note: 'For AutoText kept with a document: where its own FIB is, in 512-byte pages; 0 for none.' });
    const flags = r.bits('Flags', 'fDot to fObfuscated', 2, FLAGS, 'What kind of document it is, and how it was saved.');
    r.u16('Oldest version that reads it', 'nFibBack', { note: 'The oldest version of the format a program must know to read it.', show: (v) => `${n(v)}: ${versionOf(v)}` });
    if (old) {
        r.u16('Password check', 'nHash', { note: 'When it’s encrypted, a check of the password.', hex: true });
        r.u16('Key', 'nKey', { note: 'When it’s encrypted, made from the password.', hex: true });
    } else r.u32('Key', 'lKey', { note: 'When it’s encrypted, a check of the password; when it’s obfuscated, the key.', hex: true });
    r.pick('Made on', 'envr', 1, { 0: 'Windows', 1: 'Mac' }, 'The system of the program that made it.');
    if (old) r.u8('Reserved', undefined, { note: 'Ignored by Word 6.0 and 95.' });
    else r.bits('More flags', 'fMac to fSpare0', 1, MORE_FLAGS, 'Where it was saved, and whether Word’s page settings take the place of its own.');
    if (old) {
        r.u16('Character set', 'chse', { note: 'The text’s character set: 0 for Windows’, 256 for the Mac’s.' });
        r.u16('Tables’ character set', 'chseTables', { note: 'The character set of the strings in its tables.' });
        r.u32('Text starts', 'fcMin', { note: 'Where the text starts in this stream.', hex: true });
        r.u32('Text ends', 'fcMac', { note: 'Where the text ends in this stream, with its formatting’s last page.', hex: true });
    } else {
        r.u16('Reserved', 'reserved3', { note: 'Ignored.' });
        r.u16('Reserved', 'reserved4', { note: 'Ignored.' });
        r.u32('Reserved', 'reserved5', { note: 'Ignored. Word 6.0 and 95 kept where the text starts here.', hex: true });
        r.u32('Reserved', 'reserved6', { note: 'Ignored. Word 6.0 and 95 kept where the text ends here.', hex: true });
    }
    return `${versionOf(nFib)}${flags & 1 ? ', a template' : ''}${flags & 0x100 ? ', encrypted' : ''}`;
}

/** The counts of characters, as many as `count` from COUNTS (the rest reserved). */
function counts(r: FieldReader, from: number, how: number): number {
    let text = 0;
    for (let i = 0; i < how; i++) {
        const [term, name, note] = COUNTS[from + i] ?? [`reserved${i}`, 'Reserved', 'Ignored.'];
        const v = r.i32(name, term, { note });
        if (term === 'ccpText') text = Math.max(0, v);
    }
    return text;
}

/** One pair: where something is, and its size. */
function pair(r: FieldReader, part: FibPart, pairs: FibPair[], old = false): void {
    const fc = r.u32At(r.at);
    const lcb = r.u32At(r.at + 4);
    pairs.push({ part, fc, lcb });
    const where = part.inWord || old ? 'in the WordDocument stream' : 'in the table stream';
    r.group(
        part.name,
        `fc${part.term}, lcb${part.term}`,
        () => {
            r.u32('Where', `fc${part.term}`, { note: `Where it starts, ${where}.`, show: (v) => (lcb ? h(v, 8) : 'None') });
            r.u32('Size', `lcb${part.term}`, { note: 'How many bytes it takes; 0 when there’s none.', show: bytesLabel });
            return lcb ? `${bytesLabel(lcb)} at ${h(fc, 8)}` : 'None';
        },
        part.note
    );
}

/** From Word 97 on. In an encrypted document only the first 68 bytes, to cbMac, are left plain ([MS-DOC] 2.2.6.1, 2.2.6.2). */
function rest97(r: FieldReader, pairs: FibPair[], encrypted: boolean): { ccpText: number; nFibNew: number } {
    const csw = r.u16('16-bit values', 'csw', { note: 'How many 16-bit values follow: 14.' });
    r.group(
        '16-bit values',
        'FibRgW97',
        () => {
            for (let i = 0; i < Math.min(csw, 13); i++) r.u16('Reserved', `reserved${i + 1}`, { note: 'Ignored.' });
            if (csw >= 14) r.u16('East Asian language', 'lidFE', { note: 'The East Asian language of the version of Word that saved it, when it’s East Asian.', show: language });
            for (let i = 14; i < csw && i < 200; i++) r.u16('More', undefined, { note: 'More than Word 97 has: ignored.' });
            return plural(csw, 'value');
        },
        'Values Word 97 kept, nearly all now ignored.'
    );
    const cslw = r.u16('32-bit values', 'cslw', { note: 'How many 32-bit values follow: 22.' });
    let ccpText = 0;
    r.group(
        '32-bit values',
        'FibRgLw97',
        () => {
            r.u32('Stream’s size', 'cbMac', { note: 'How many bytes of the WordDocument stream count. Bytes past it are ignored.', show: bytesLabel });
            if (encrypted) return 'The rest is encrypted';
            r.u32('Reserved', 'reserved1', { note: 'Ignored.' });
            r.u32('Reserved', 'reserved2', { note: 'Ignored.' });
            ccpText = counts(r, 0, Math.min(Math.max(0, cslw - 3), 8));
            for (let i = 11; i < cslw && i < 300; i++) r.u32('Reserved', `reserved${i - 7}`, { note: 'Ignored.' });
            return `${n(ccpText)} characters of text`;
        },
        'The stream’s size, and how many characters each part of the text has.'
    );
    if (encrypted) return { ccpText, nFibNew: 0 };
    const count = r.u16('Pairs', 'cbRgFcLcb', { note: 'How many pairs of a place and a size follow: 93 for Word 97, more for later versions.' });
    r.group(
        'Where everything is',
        'fibRgFcLcbBlob',
        () => {
            const lists: [string, string, FibPart[]][] = [
                ['Word 97’s', 'FibRgFcLcb97', FIB_97],
                ['Word 2000’s', 'FibRgFcLcb2000', FIB_2000],
                ['Word 2002’s', 'FibRgFcLcb2002', FIB_2002],
                ['Word 2003’s', 'FibRgFcLcb2003', FIB_2003],
                ['Word 2007’s', 'FibRgFcLcb2007', FIB_2007],
            ];
            let left = count;
            for (const [name, term, list] of lists) {
                const slots = list.length + (term === 'FibRgFcLcb97' ? 1 : 0);
                if (left <= 0) break;
                const here = Math.min(left, slots);
                left -= here;
                r.group(
                    name,
                    term,
                    () => {
                        for (let i = 0, p = 0; i < here; i++) {
                            if (term === 'FibRgFcLcb97' && i === MODIFIED_AFTER) {
                                r.u32('Last saved, low half', 'dwLowDateTime', { note: 'When it was last saved: the low 32 bits of a Windows FILETIME. Word may leave it 0.', hex: true });
                                r.u32('Last saved, high half', 'dwHighDateTime', { note: 'The high 32 bits of that time.', hex: true });
                                continue;
                            }
                            pair(r, list[p++], pairs);
                        }
                        return plural(here, 'pair');
                    },
                    `The pairs ${name.replace('’s', '')} added.`
                );
            }
            for (let i = 0; i < left && i < 1000; i++) r.bytes('More', undefined, 8, 'More pairs than Word 2007 has: ignored.');
        },
        'Where each of the document’s structures is, and how big it is.'
    );
    let nFibNew = 0;
    if (r.at + 2 <= r.data.length && count > 93) {
        const cswNew = r.u16('Newer values', 'cswNew', { note: 'How many 16-bit values follow, from the newest version that saved it.' });
        if (cswNew)
            r.group(
                'Newer values',
                'FibRgCswNew',
                () => {
                    nFibNew = r.u16('Version', 'nFibNew', { note: 'The version of the format, from Word 2000 on.', show: (v) => `${n(v)}: ${versionOf(v)}` });
                    if (cswNew >= 2) r.u16('Fast saves', 'cQuickSavesNew', { note: 'How many fast saves in a row it had.' });
                    if (cswNew >= 5) {
                        r.u16('Theme’s language', 'lidThemeOther', { note: 'The language of the theme’s Latin fonts.', show: language });
                        r.u16('Theme’s East Asian language', 'lidThemeFE', { note: 'The language of the theme’s East Asian fonts.', show: language });
                        r.u16('Theme’s complex script language', 'lidThemeCS', { note: 'The language of the theme’s complex script fonts.', show: language });
                    }
                    for (let i = cswNew >= 5 ? 5 : Math.min(cswNew, 2); i < cswNew && i < 200; i++) r.u16('More', undefined, { note: 'More than Word 2007 has: ignored.' });
                    return versionOf(nFibNew);
                },
                'What versions from Word 2000 on add.'
            );
    }
    return { ccpText, nFibNew };
}

/** Word 6.0's and 95's: from 0x20, at fixed places. */
function rest67(r: FieldReader, pairs: FibPair[]): number {
    r.u32('Stream’s size', 'cbMac', { note: 'How many bytes of the WordDocument stream count.', show: bytesLabel });
    r.bytes('Reserved', undefined, 16, 'Ignored.');
    const text = counts(r, 0, 8);
    r.u32('Reserved', undefined, { note: 'Ignored.' });
    const list = FIB_97.slice(0, 62).map((p, i): FibPart => (i === 38 ? OLD_DRAWINGS[0] : i === 39 ? OLD_DRAWINGS[1] : { ...p, inWord: true }));
    r.group(
        'Where everything is',
        undefined,
        () => {
            for (let i = 0; i < 62; i++) {
                if (i === 38) {
                    r.u16('Reserved', undefined, { note: 'Ignored.' });
                    r.u16('Character formatting’s first page', 'pnChpFirst', { note: 'The first 512-byte page of character formatting, when it’s all in one stretch.' });
                    r.u16('Paragraph formatting’s first page', 'pnPapFirst', { note: 'The first 512-byte page of paragraph formatting, when it’s all in one stretch.' });
                    r.u16('Character formatting’s pages', 'cpnBteChp', { note: 'How many pages of character formatting there are.' });
                    r.u16('Paragraph formatting’s pages', 'cpnBtePap', { note: 'How many pages of paragraph formatting there are.' });
                }
                pair(r, list[i], pairs, true);
            }
        },
        'Where each of the document’s structures is in this stream, and how big it is.'
    );
    return text;
}

const OLD_DRAWINGS: FibPart[] = [
    { term: 'PlcfdoaMom', name: 'Drawn objects in the text', note: 'Where each object drawn with Word 6.0’s drawing tools is anchored in the text.', inWord: true },
    { term: 'PlcfdoaHdr', name: 'Drawn objects in headers', note: 'Where each object drawn with Word 6.0’s drawing tools is anchored in the headers.', inWord: true },
];
