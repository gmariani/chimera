import { bytesLabel, field } from '../../core/bytes';
import { type BitPart, type Budget, FieldReader, glimpse, h, n, notBrokenDown, plural, quoted, wideText } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { encryptionHeader } from './crypto-header';
import type { StreamLayout } from './msg';
import { type ArtPicture, type DelayedPicture, readOfficeArt, unpackPicture } from './office-art';
import { type FibPair, language, readFib } from './word-fib';
import { STRUCTURE_TYPES } from './word-names';
import { SPRMS } from './word-sprms';

/**
 * What a Word document's streams hold, part by part ([MS-DOC]): the WordDocument stream's FIB, its text (in the pieces
 * the piece table lists), the 512-byte pages of character and paragraph formatting (FKPs) and each section's
 * formatting; the table stream's structures, which the FIB points to; and the Data stream's pictures. Formatting is a
 * list of properties (sprms), each a 2-byte code that says what it is and how big its value is, then the value.
 *
 * Word 6.0 and 95 keep their structures in the WordDocument stream, and their properties are coded differently: their
 * FIB and structures are shown, their properties as they are.
 *
 * See [MS-DOC], "Word (.doc) Binary File Format" (https://learn.microsoft.com/openspecs/office_file_formats/ms-doc);
 * [MS-ODRAW] for the drawings, whose pictures Word keeps in the WordDocument stream; [MS-OFFCRYPTO] for the encryption
 * header. Word 6.0's and 95's string tables, font table and drawn objects are as LibreOffice's Word importer reads them
 * (sw/source/filter/ww8/ww8scan.cxx; facts only).
 */

export interface WordPicture {
    name: string;
    /** The stream it's in, and where. */
    stream: string;
    at: number;
    data: Uint8Array;
}

export interface WordStructure {
    layouts: Map<string, StreamLayout>;
    pictures: WordPicture[];
    problems: string[];
}

const PAGE = 512;
const KINDS: Record<number, string> = { 1: 'Paragraph', 2: 'Character', 3: 'Picture', 4: 'Section', 5: 'Table' };
const SIZES: Record<number, string> = { 0: '1 byte (on or off)', 1: '1 byte', 2: '2 bytes', 3: '4 bytes', 4: '2 bytes', 5: '2 bytes', 6: 'Its own size first', 7: '3 bytes' };
const SPRM_PARTS: BitPart[] = [
    [0, 9, 'Number', 'ispmd', 'Which property of its kind.'],
    [9, 1, 'Special', 'fSpec', 'Whether its value is handled in a way of its own.'],
    [10, 3, 'Kind', 'sgc', 'What it formats.', KINDS],
    [13, 3, 'Value’s size', 'spra', 'How many bytes its value takes.', SIZES],
];
const YES_NO: Record<number, string> = { 0: 'No', 1: 'Yes' };
const TOGGLE: Record<number, string> = { 0: 'Off', 1: 'On', 128: 'As the style has it', 129: 'The opposite of the style' };
const JUSTIFY: Record<number, string> = {
    0: 'Left',
    1: 'Centered',
    2: 'Right',
    3: 'Justified',
    4: 'Distributed',
    5: 'Justified (medium)',
    6: 'Justified (most)',
    7: 'Justified (least)',
    8: 'Justified (Thai)',
};
const UNDERLINE: Record<number, string> = { 0: 'None', 1: 'Single', 2: 'Words only', 3: 'Double', 4: 'Dotted', 6: 'Thick', 7: 'Dashed', 9: 'Dot-dash', 10: 'Dot-dot-dash', 11: 'Wave' };
// prettier-ignore
const COLORS: Record<number, string> = {
    0: 'Automatic', 1: 'Black', 2: 'Blue', 3: 'Cyan', 4: 'Green', 5: 'Magenta', 6: 'Red', 7: 'Yellow', 8: 'White', 9: 'Dark blue', 10: 'Dark cyan', 11: 'Dark green', 12: 'Dark magenta',
    13: 'Dark red', 14: 'Dark yellow', 15: 'Dark gray', 16: 'Light gray',
};
const BREAKS: Record<number, string> = { 0: 'Continuously', 1: 'In a new column', 2: 'On a new page', 3: 'On an even page', 4: 'On an odd page' };
/** Built-in styles' names, by sti ([ECMA-376] 17.7.4.9's table). */
// prettier-ignore
const STYLES: Record<number, string> = {
    0: 'Normal', 1: 'Heading 1', 2: 'Heading 2', 3: 'Heading 3', 4: 'Heading 4', 5: 'Heading 5', 6: 'Heading 6', 7: 'Heading 7', 8: 'Heading 8', 9: 'Heading 9', 10: 'Index 1',
    19: 'TOC 1', 29: 'Footnote Text', 30: 'Annotation Text', 31: 'Header', 32: 'Footer', 33: 'Index Heading', 34: 'Caption', 38: 'Footnote Reference', 39: 'Annotation Reference',
    40: 'Line Number', 41: 'Page Number', 42: 'Endnote Reference', 43: 'Endnote Text', 47: 'List', 62: 'Title', 64: 'Signature', 65: 'Default Paragraph Font', 66: 'Body Text',
    74: 'Subtitle', 85: 'Hyperlink', 86: 'FollowedHyperlink', 87: 'Strong', 88: 'Emphasis', 89: 'Document Map', 90: 'Plain Text', 105: 'Table Normal', 106: 'No List', 153: 'Table Grid',
    4094: 'User-defined',
};
const STYLE_KINDS: Record<number, string> = { 1: 'Paragraph', 2: 'Character', 3: 'Table', 4: 'Numbering' };
/** What each string of SttbfAssoc is, by its place ([MS-DOC] 2.9.272). */
// prettier-ignore
const ASSOCIATED = ['Unused', 'Template', 'Title', 'Subject', 'Keywords', 'Unused', 'Author', 'Last saved by', 'Mail merge’s data', 'Mail merge’s header', 'Criterion 1', 'Criterion 2',
    'Criterion 3', 'Criterion 4', 'Criterion 5', 'Criterion 6', 'Criterion 7', 'Write reservation password', 'Unused'];
/** The size of each item of a PLC, by the structure's term. */
// prettier-ignore
const PLC_ITEMS: Record<string, [size: number, item: string, term: string, note: string]> = {
    PlcffndRef: [2, 'Footnote', 'FRD', 'Whether the footnote numbers itself: 0 for a custom mark.'], PlcfendRef: [2, 'Endnote', 'FRD', 'Whether the endnote numbers itself: 0 for a custom mark.'],
    PlcffndTxt: [0, '', '', ''], PlcfendTxt: [0, '', '', ''], PlcfandTxt: [0, '', '', ''], PlcfHdd: [0, '', '', ''], PlcfGlsy: [0, '', '', ''], PlcfBkl: [0, '', '', ''], PlcfAtnBkl: [0, '', '', ''],
    PlcfandRef: [30, 'Comment', 'ATRDPre10', 'Its author’s initials, and which bookmark has the text it’s about.'],
    PlcfFldMom: [2, 'Field mark', 'FLD', 'Which mark it is (a start, a separator or an end), and what kind of field.'], PlcfFldHdr: [2, 'Field mark', 'FLD', 'Which mark it is, and what kind of field.'],
    PlcfFldFtn: [2, 'Field mark', 'FLD', 'Which mark it is, and what kind of field.'], PlcfFldAtn: [2, 'Field mark', 'FLD', 'Which mark it is, and what kind of field.'],
    PlcfFldEdn: [2, 'Field mark', 'FLD', 'Which mark it is, and what kind of field.'], PlcfFldTxbx: [2, 'Field mark', 'FLD', 'Which mark it is, and what kind of field.'],
    PlcffldHdrTxbx: [2, 'Field mark', 'FLD', 'Which mark it is, and what kind of field.'],
    PlcfBkf: [4, 'Bookmark', 'FBKF', 'Which bookmark ends where, and whether it’s a column of a table.'], PlcfAtnBkf: [4, 'Comment’s bookmark', 'FBKF', 'Which bookmark ends where.'],
    PlcSpaMom: [26, 'Shape', 'SPA', 'The shape’s number, where it is on the page, and how text wraps around it.'], PlcSpaHdr: [26, 'Shape', 'SPA', 'The shape’s number, where it is, and how text wraps around it.'],
    PlcftxbxTxt: [22, 'Text box', 'FTXBXS', 'Which shape the text box is, and the next one its text runs on to.'], PlcfHdrtxbxTxt: [22, 'Text box', 'FTXBXS', 'Which shape the text box is, and the next one.'],
    PlcfTxbxBkd: [6, 'Break', 'Tbkd', 'Which text box the text breaks into.'], PlcfTxbxHdrBkd: [6, 'Break', 'Tbkd', 'Which text box the text breaks into.'],
    PlcfSpl: [2, 'Spelling state', 'SPLS', 'Whether the stretch was checked, and what was found.'], PlcfGram: [2, 'Grammar state', 'SPLS', 'Whether the stretch was checked, and what was found.'],
    PlcfdoaMom: [6, 'Drawn object', '', 'Where the object’s data is.'], PlcfdoaHdr: [6, 'Drawn object', '', 'Where the object’s data is.'],
};
/** String tables, by the structure's term: what each string is. */
const STTBS: Record<string, string> = {
    SttbfGlsy: 'An AutoText entry’s name.',
    SttbfBkmk: 'A bookmark’s name.',
    SttbfAssoc: 'A string that goes with the document.',
    SttbfAtnBkmk: 'A comment’s bookmark: its number.',
    SttbfRMark: 'The name of someone who made changes.',
    SttbfCaption: 'A kind of caption.',
    SttbfAutoCaption: 'A caption Word adds by itself.',
    SttbSavedBy: 'Who saved it, then where: one save is two strings.',
    SttbFnm: 'A file it refers to.',
    SttbGlsyStyle: 'A style AutoText uses.',
    SttbListNames: 'A list’s name.',
    SttbTtmbd: 'An embedded font.',
    SttbfBkmkFactoid: 'A smart tag’s bookmark.',
    SttbProtUser: 'Who may edit a protected range.',
    SttbfBkmkSdt: 'A content control’s bookmark.',
    SttbfBkmkProt: 'A protected range’s bookmark.',
    SttbRgtplc: 'A list style.',
    SttbfIntlFld: 'Unused.',
};

/** Reads what the streams hold; null when WordDocument doesn't start with a FIB. */
export function readWordStructure(word: Uint8Array, table: { name: string; data: Uint8Array } | null, data: Uint8Array | null, budget: Budget): WordStructure | null {
    const fib = readFib(word);
    if (!fib) return null;
    const problems: string[] = [];
    const pictures: WordPicture[] = [];
    const wordFields: Field[] = [...fib.fields];
    const encrypted = !!(fib.flags & 0x100);
    // Word 6.0 and 95 have no table stream: what the FIB points to is in WordDocument.
    const tables = fib.old ? { name: 'WordDocument', data: word } : table;
    const tableFields: Field[] = [];
    const book = new Book();
    const layouts = new Map<string, StreamLayout>();
    const finish = () => {
        layouts.set('WordDocument', {
            name: 'WordDocument',
            term: 'WordDocument Stream',
            value: fib.version,
            note: 'The document’s text, its formatting, and the FIB that says where the rest is.',
            fields: tile(word, wordFields),
        });
        if (table && !fib.old)
            layouts.set(table.name, {
                name: table.name,
                term: 'Table Stream',
                note: 'The document’s tables: styles, fonts, sections, the piece table and the rest the FIB points to.',
                fields: tile(table.data, tableFields),
            });
        return { layouts, pictures, problems };
    };
    if (encrypted) {
        const rest = (d: Uint8Array, from: number) => (d.length > from ? [field('Encrypted', from, d.length - from, bytesLabel(d.length - from), 'Can’t be read without the password.')] : []);
        wordFields.push(...rest(word, fib.end));
        // RC4's header, which says how, is at the start of the table stream, as many bytes as lKey says; XOR obfuscation has none.
        const header = fib.flags & 0x8000 ? 0 : Math.min(table?.data.length ?? 0, new FieldReader(word, 0).u32At(0x0e));
        if (table && !fib.old && header) {
            const r = new FieldReader(table.data.subarray(0, header), 0);
            r.group(
                'Encryption header',
                'EncryptionHeader',
                () => {
                    const how = header >= 4 ? encryptionHeader(r, header) : bytesLabel(header);
                    if (r.at < header) r.bytes('The rest', undefined, header - r.at, 'More of the header than this app reads.');
                    return how;
                },
                'How it’s encrypted, and what checks the password. It isn’t encrypted itself.'
            );
            tableFields.push(...r.fields);
        }
        if (table && !fib.old) tableFields.push(...rest(table.data, header));
        return finish();
    }
    if (!tables) return finish();

    // The structures the FIB points to, in the table stream (or WordDocument, for Word 6.0 and 95).
    const at = (term: string) => fib.pairs.find((p) => p.part.term === term && p.lcb);
    const fits = (p: FibPair, d: Uint8Array) => p.fc + p.lcb <= d.length;
    const done = new Set<FibPair>();
    // Fonts and styles first: properties name them.
    for (const term of ['SttbfFfn', 'Stshf']) {
        const p = at(term);
        if (p && fits(p, tables.data)) {
            const out = fib.old ? wordFields : tableFields;
            out.push(structure(tables.data, p, budget, book, fib.old, problems));
            done.add(p);
        }
    }
    for (const p of fib.pairs) {
        if (!p.lcb || done.has(p)) continue;
        const d = p.part.inWord ? word : tables.data;
        const name = p.part.inWord ? 'WordDocument' : tables.name;
        if (!fits(p, d)) {
            problems.push(
                `Its FIB points past the end of “${name}” for ${p.part.name === 'Unused' ? 'an unused part' : `the ${p.part.name.toLowerCase()}`} (${p.part.term}): ${bytesLabel(p.lcb)} at ${n(p.fc)}.`
            );
            continue;
        }
        (p.part.inWord ? wordFields : tableFields).push(structure(d, p, budget, book, fib.old, problems));
    }

    // The text: one stretch for Word 6.0 and 95 unless fast-saved, else the pieces of the piece table.
    if (fib.old && fib.fcMin < fib.end) problems.push(`Its FIB says its text starts at ${h(fib.fcMin, 4)}, inside the FIB itself, which ends at ${h(fib.end, 4)}: one of them is wrong.`);
    if (fib.old && !(fib.flags & 4)) {
        const end = Math.min(word.length, fib.fcMac);
        if (fib.fcMin < end) {
            const wide = !!(fib.flags & 0x1000);
            const text = new TextDecoder(wide ? 'utf-16le' : 'windows-1252').decode(word.subarray(fib.fcMin, end));
            wordFields.push(field('Text', fib.fcMin, end - fib.fcMin, glimpse(text), 'The document’s text: the main text, then footnotes, headers and the rest, in the order the FIB counts them.'));
        }
    }
    for (const piece of book.pieces) {
        const size = piece.chars * (piece.compressed ? 1 : 2);
        if (piece.at + size > word.length) continue;
        const text = new TextDecoder(piece.compressed ? 'windows-1252' : 'utf-16le').decode(word.subarray(piece.at, piece.at + size));
        wordFields.push(
            field(
                `Text, piece ${n(piece.i + 1)}`,
                piece.at,
                size,
                glimpse(text) || '(spaces)',
                `Characters ${n(piece.cp)} to ${n(piece.cp + piece.chars)} of the text, ${piece.compressed ? 'one byte each, in Windows’ code page 1252' : 'in UTF-16'}.`
            )
        );
    }

    // The formatting's pages, and the sections' formatting.
    const pages = new Map<number, 'chp' | 'pap'>();
    for (const [pn, kind] of book.pages) if (!pages.has(pn)) pages.set(pn, kind);
    let shown = 0;
    for (const [pn, kind] of [...pages].sort((a, b) => a[0] - b[0])) {
        const from = pn * PAGE;
        if (from + PAGE > word.length) {
            problems.push(`Its ${kind === 'chp' ? 'character' : 'paragraph'} formatting is said to be on page ${n(pn)}, at ${n(from)}, past the end of its WordDocument stream.`);
            continue;
        }
        if (!budget.open || shown++ > 2000) {
            wordFields.push(notBrokenDown(from, PAGE, `${kind === 'chp' ? 'Character' : 'Paragraph'} formatting’s page`));
            continue;
        }
        const f = formattingPage(word, from, kind, fib.old, book, budget);
        wordFields.push(f);
        budget.take(f);
    }
    for (const at of [...new Set(book.sections)].sort((a, b) => a - b)) {
        if (at < 0 || at + 2 > word.length || at === 0xffffffff) continue;
        const r = new FieldReader(word, at);
        r.group(
            'Section’s formatting',
            'Sepx',
            () => {
                const size = r.i16('Size', 'cb', { note: 'How many bytes the properties take.', show: bytesLabel });
                if (fib.old) r.bytes('Properties', 'grpprl', Math.min(Math.max(0, size), word.length - r.at), OLD_PROPERTIES);
                else properties(r, Math.min(word.length, r.at + Math.max(0, size)), book, budget);
                return fib.old ? plural(Math.max(0, size), 'byte') : sets(r, 'Nothing set');
            },
            'How one section is laid out: its page size, margins, columns, headers and numbering.'
        );
        wordFields.push(...r.fields);
    }

    // The drawings' pictures, which Word keeps in this stream: each where the drawings' list of pictures says.
    const inWord: ArtPicture[] = [];
    for (const d of book.delayed.sort((a, b) => a.at - b.at)) {
        if (!budget.open || d.at + 8 > word.length || wordFields.some((f) => d.at < f.offset + f.length && d.at + d.size > f.offset)) continue;
        if (d.at + d.size > word.length) {
            problems.push(`Its drawings say a picture is ${bytesLabel(d.size)} at ${n(d.at)} in its WordDocument stream, past the stream’s end.`);
            continue;
        }
        const art = readOfficeArt(word, d.at, d.at + d.size, budget, 0, inWord);
        wordFields.push(...art);
        budget.take(...art);
    }
    keep(pictures, word, inWord, 'WordDocument');

    // Pictures in the Data stream: each where a character's formatting says.
    if (data && !fib.old) {
        const dataFields: Field[] = [];
        for (const loc of [...new Set(book.pictures)].sort((a, b) => a - b)) {
            if (loc + 0x44 > data.length || dataFields.some((f) => loc >= f.offset && loc < f.offset + f.length)) continue;
            if (!budget.open) break;
            const found: ArtPicture[] = [];
            const f = picture(data, loc, budget, found);
            dataFields.push(f);
            budget.take(f);
            keep(pictures, data, found, 'Data');
        }
        layouts.set('Data', { name: 'Data', term: 'Data Stream', note: 'The pictures and objects the text refers to.', fields: tile(data, dataFields) });
    }
    keep(pictures, tables.data, book.art, tables.name);
    return finish();
}

/** Pictures, as entries: metafiles unpacked, those that won't unpack left out. */
function keep(pictures: WordPicture[], bytes: Uint8Array, found: ArtPicture[], stream: string): void {
    for (const p of found) {
        if (pictures.length >= 500) return;
        const data = unpackPicture(bytes, p);
        if (data) pictures.push({ name: `Picture ${n(pictures.length + 1)}.${p.ext}`, stream, at: p.from, data });
    }
}

const OLD_PROPERTIES = 'Word 6.0’s and 95’s properties, each a 1-byte code and its value. They aren’t broken down here.';

/** What the structures say that others need: the pieces of text, pages of formatting, fonts, styles. */
class Book {
    pieces: { i: number; cp: number; chars: number; at: number; compressed: boolean }[] = [];
    pages: [pn: number, kind: 'chp' | 'pap'][] = [];
    sections: number[] = [];
    pictures: number[] = [];
    fonts: string[] = [];
    styles: string[] = [];
    art: ArtPicture[] = [];
    delayed: DelayedPicture[] = [];
}

/** The fields, and those in them, without what runs past `end`: a stream cut off partway through its FIB. */
function cutAt(end: number, fields: Field[]): Field[] {
    return fields.flatMap((f) => {
        if (f.offset + f.length <= end) return [f];
        return f.offset < end ? [{ ...f, length: end - f.offset, children: f.children && cutAt(end, f.children) }] : [];
    });
}

/** Fields sorted and fitted together: overlaps cut, what's between named. */
function tile(data: Uint8Array, fields: Field[]): Field[] {
    const sorted = cutAt(data.length, fields).sort((a, b) => a.offset - b.offset || b.length - a.length);
    const out: Field[] = [];
    let covered = 0;
    const gap = (to: number) => {
        if (to <= covered) return;
        const zeros = data.subarray(covered, to).every((v) => v === 0);
        out.push(
            field(
                zeros ? 'Zeros' : 'Not referred to',
                covered,
                to - covered,
                bytesLabel(to - covered),
                zeros ? 'Padding.' : 'Bytes nothing the FIB points to covers: often left from earlier saves, which can still hold old text.'
            )
        );
    };
    for (const f of sorted) {
        if (f.offset < covered) continue;
        gap(f.offset);
        out.push(f);
        covered = f.offset + f.length;
    }
    gap(data.length);
    return out;
}

// prettier-ignore
const FIELD_TYPES: Record<number, string> = {
    1: 'Unreadable', 2: 'REF, without its keyword', 3: 'REF', 5: 'FTNREF', 6: 'SET', 7: 'IF', 8: 'INDEX', 10: 'STYLEREF', 12: 'SEQ', 13: 'TOC', 14: 'INFO', 15: 'TITLE', 16: 'SUBJECT', 17: 'AUTHOR',
    18: 'KEYWORDS', 19: 'COMMENTS', 20: 'LASTSAVEDBY', 21: 'CREATEDATE', 22: 'SAVEDATE', 23: 'PRINTDATE', 24: 'REVNUM', 25: 'EDITTIME', 26: 'NUMPAGES', 27: 'NUMWORDS', 28: 'NUMCHARS',
    29: 'FILENAME', 30: 'TEMPLATE', 31: 'DATE', 32: 'TIME', 33: 'PAGE', 35: 'QUOTE', 36: 'INCLUDE', 37: 'PAGEREF', 38: 'ASK', 39: 'FILLIN', 40: 'DATA', 41: 'NEXT', 42: 'NEXTIF', 43: 'SKIPIF',
    44: 'MERGEREC', 45: 'DDE', 46: 'DDEAUTO', 47: 'GLOSSARY', 48: 'PRINT', 49: 'EQ', 50: 'GOTOBUTTON', 51: 'MACROBUTTON', 52: 'AUTONUMOUT', 53: 'AUTONUMLGL', 54: 'AUTONUM', 55: 'IMPORT',
    56: 'LINK', 57: 'SYMBOL', 58: 'EMBED', 59: 'MERGEFIELD', 60: 'USERNAME', 61: 'USERINITIALS', 62: 'USERADDRESS', 63: 'BARCODE', 64: 'DOCVARIABLE', 65: 'SECTION', 66: 'SECTIONPAGES',
    67: 'INCLUDEPICTURE', 68: 'INCLUDETEXT', 69: 'FILESIZE', 70: 'FORMTEXT', 71: 'FORMCHECKBOX', 72: 'NOTEREF', 73: 'TOA', 75: 'MERGESEQ', 79: 'AUTOTEXT', 80: 'COMPARE', 81: 'ADDIN',
    83: 'FORMDROPDOWN', 84: 'ADVANCE', 85: 'DOCPROPERTY', 87: 'CONTROL', 88: 'HYPERLINK', 89: 'AUTOTEXTLIST', 90: 'LISTNUM', 91: 'HTMLCONTROL', 92: 'BIDIOUTLINE', 93: 'ADDRESSBLOCK',
    94: 'GREETINGLINE', 95: 'SHAPE',
};
const MARKS: Record<number, string> = { 0x13: 'Start', 0x14: 'Separator', 0x15: 'End' };
const CHECKS: Record<number, string> = { 1: 'Being checked', 2: 'May need checking', 3: 'Needs checking', 4: 'Being edited', 5: 'Foreign', 7: 'Clean', 8: 'Error', 9: 'Error', 10: 'Error' };
const twipsText = (v: number) => `${n(v)} twips (${(v / 1440).toLocaleString('en-US', { maximumFractionDigits: 2 })} in)`;

/** PLC items that are read field by field, by their type. */
const ITEMS: Record<string, (r: FieldReader, name: string, note: string) => void> = {
    FRD: (r, name, note) => {
        r.i16(name, 'nAuto', { note, show: (v) => (v > 0 ? 'Numbered' : v === 0 ? 'Custom mark' : n(v)) });
    },
    FLD: (r, name, note) =>
        r.group(
            name,
            'FLD',
            () => {
                const ch = r.u8At(r.at) & 31;
                r.bits('Which', 'fldch', 1, [[0, 5, 'Mark', 'ch', 'A field’s start (0x13), the separator before its result (0x14), or its end (0x15).', MARKS], [5, 3, 'Reserved', 'reserved', 'Ignored.']], 'Which of a field’s marks it is.', (v) => MARKS[v & 31] ?? h(v, 2)); // prettier-ignore
                if (ch === 0x13) return `Start of ${FIELD_TYPES[r.pick('Kind', 'grffld', 1, FIELD_TYPES, 'What kind of field it is: the code Word last found in it.')] ?? 'an unknown field'}`;
                if (ch === 0x15) {
                    r.bits('End flags', 'grffldEnd', 1, [
                        [0, 1, 'Differs', 'fDiffer', 'It shows its result when the document is set to show codes.'],
                        [1, 1, 'Embedded object gone', 'fZombieEmbed', 'Its result holds an OLE object, but the field isn’t an embedding any more.'],
                        [2, 1, 'Result changed', 'fResultsDirty', 'Its result was edited or formatted since it was last worked out.'],
                        [3, 1, 'Result edited', 'fResultsEdited', 'Its result was edited since it was last worked out.'],
                        [4, 1, 'Locked', 'fLocked', 'It isn’t worked out again.'],
                        [5, 1, 'Private result', 'fPrivateResult', 'Its result isn’t meant to be seen.'],
                        [6, 1, 'Nested', 'fNested', 'It’s inside another field.'],
                        [7, 1, 'Has a separator', 'fHasSep', 'It has a separator between its code and its result.'],
                    ], 'How the field behaves.'); // prettier-ignore
                    return 'End';
                }
                r.u8('Unused', 'grffld', { note: 'Ignored for a separator.' });
                return MARKS[ch] ?? 'Unknown mark';
            },
            note
        ),
    FBKF: (r, name, note) =>
        r.group(
            name,
            'FBKF',
            () => {
                const end = r.u16('Its end', 'ibkl', { note: 'Which of the ends, in the list of where bookmarks end, is this one’s, counting from 0.' });
                r.bits('Table columns', 'bkc', 2, [
                    [0, 7, 'First column', 'itcFirst', 'The first table column it covers, when it covers columns.'],
                    [7, 1, 'Reserved', 'fPub', 'Always 0.'],
                    [8, 6, 'Past the last column', 'itcLim', 'The column after the last it covers.'],
                    [14, 1, 'Kept', 'fNative', 'It’s kept when the document is saved as RTF, HTML or XML; otherwise Word made it for its own use.'],
                    [15, 1, 'Columns', 'fCol', 'It covers columns of a table.'],
                ], 'Whether it covers columns of a table, and which.'); // prettier-ignore
                return `Ends at end ${n(end)}`;
            },
            note
        ),
    SPA: (r, name, note) =>
        r.group(
            name,
            'SPA',
            () => {
                const id = r.i32('Shape', 'lid', { note: 'The shape’s number, as the drawings give it.' });
                for (const [label, term] of [
                    ['Left', 'left'],
                    ['Top', 'top'],
                    ['Right', 'right'],
                    ['Bottom', 'bottom'],
                ])
                    r.i32(label, `rca.${term}`, { note: 'Where the shape is, in twips from its anchor’s origin.', show: twipsText });
                r.bits('Placement', 'fHdr to fAnchorLock', 2, [
                    [0, 1, 'Unused', 'fHdr', 'Ignored.'],
                    [1, 2, 'Measured across from', 'bx', 'What its place across is measured from.', { 0: 'The margin', 1: 'The page', 2: 'The column' }],
                    [3, 2, 'Measured down from', 'by', 'What its place down is measured from.', { 0: 'The margin', 1: 'The page', 2: 'The paragraph' }],
                    [5, 4, 'Wrapping', 'wr', 'How text wraps around it.', { 0: 'Around its box, or none', 1: 'Above and below', 2: 'Around it, square', 3: 'None: in front or behind', 4: 'Tightly', 5: 'Through' }],
                    [9, 4, 'Sides', 'wrk', 'Which sides text wraps on.', { 0: 'Both', 1: 'Left', 2: 'Right', 3: 'The wider' }],
                    [13, 1, 'Simple place', 'fRcaSimple', 'Its place is measured from the anchor, overriding the origins above.'],
                    [14, 1, 'Behind the text', 'fBelowText', 'It’s behind the text, not in front.'],
                    [15, 1, 'Anchor locked', 'fAnchorLock', 'Its anchor stays with its paragraph.'],
                ], 'Where it’s measured from, and how text wraps around it.'); // prettier-ignore
                r.i32('Text boxes', 'cTxbx', { note: 'Ignored.' });
                return `Shape ${n(id)}`;
            },
            note
        ),
    SPLS: (r, name, note) => {
        r.bits(name, 'SPLS', 2, [
            [0, 4, 'State', 'splf', 'Whether the stretch was checked, and what was found.', CHECKS],
            [4, 1, 'Error', 'fError', 'It’s an error.'],
            [5, 1, 'Recheck around it', 'fExtend', 'It’s an error, and the text around it is checked again with it.'],
            [6, 1, 'Typo', 'fTypo', 'It’s a spelling error the grammar checker found.'],
            [7, 9, 'Unused', 'unused', 'Always 0.'],
        ], note, (v) => CHECKS[v & 15] ?? `State ${n(v & 15)}`); // prettier-ignore
    },
};

/** One structure the FIB points to. */
function structure(d: Uint8Array, p: FibPair, budget: Budget, book: Book, old: boolean, problems: string[]): Field {
    const r = new FieldReader(d.subarray(0, p.fc + p.lcb), p.fc);
    const end = p.fc + p.lcb;
    const term = p.part.term;
    const shown = { ...field(p.part.name, p.fc, p.lcb, bytesLabel(p.lcb), p.part.note, STRUCTURE_TYPES[term] ?? (term in PLC_ITEMS || term in STTBS ? term : `fc${term}`)) };
    const rest = (note = 'The rest of it, as it is.') => {
        if (r.at < end) r.bytes(r.at === p.fc ? 'Contents' : 'The rest', undefined, end - r.at, note);
    };
    const own = budget.list();
    try {
        if (term === 'Clx' && !old) clx(r, end, book, own);
        else if (term === 'PlcfBteChpx' || term === 'PlcfBtePapx')
            plc(
                r,
                end,
                old ? 2 : 4,
                own,
                'Page',
                (i) => bte(r, old, term === 'PlcfBteChpx' ? 'chp' : 'pap', book, i),
                'Where the runs start, in bytes of the WordDocument stream; the last is where the last ends.',
                true
            );
        else if (term === 'PlcfSed') plc(r, end, 12, own, 'Section', () => sed(r, book), 'Where each section ends in the text, counting characters; the first is 0.');
        else if (term === 'SttbfFfn') fonts(r, end, book, old, own);
        else if (term === 'Stshf' && !old) styles(r, end, book, own);
        else if (term === 'DggInfo' && !old) drawings(r, end, own, book);
        else if (term === 'GrpXstAtnOwners' && !old) names(r, end, own);
        else if (term in STTBS) sttb(r, end, STTBS[term], term === 'SttbfAssoc', own, old);
        else if (term in PLC_ITEMS) {
            const [size, item, itemTerm, note] = PLC_ITEMS[term];
            const read = ITEMS[itemTerm];
            plc(
                r,
                end,
                size,
                own,
                item,
                size ? (i) => (read ? read(r, `${item} ${n(i + 1)}`, note) : r.bytes(`${item} ${n(i + 1)}`, itemTerm || undefined, size, note)) : undefined,
                'Where each item starts in its part of the text, counting characters; the last is where the last ends.'
            );
        }
    } catch (e) {
        problems.push(`Its ${p.part.name.toLowerCase()} can’t be read: ${e instanceof Error ? e.message : e}`);
        r.fields = [];
        r.at = p.fc;
    }
    rest();
    budget.take(...r.fields);
    shown.children = r.fields;
    return shown;
}

/** A PLC: positions, then an item for each but the last. */
function plc(r: FieldReader, end: number, size: number, budget: Budget, item: string, read: ((i: number) => void) | undefined, positions: string, fc = false): void {
    const count = (end - r.at - 4) / (4 + size);
    if (!Number.isInteger(count) || count < 0) {
        r.bytes('Contents', undefined, end - r.at, `Its size isn’t that of a list of positions and ${size}-byte items: not broken down.`);
        return;
    }
    r.group(
        'Positions',
        fc ? 'aFC' : 'aCP',
        () => {
            for (let i = 0; i <= count; i++) {
                if (i >= 2000 || !budget.open) {
                    r.bytes('More positions', undefined, (count + 1 - i) * 4, 'The rest of the positions, not shown one by one.');
                    break;
                }
                r.u32(`Position ${n(i)}`, `${fc ? 'aFC' : 'aCP'}[${i}]`, { note: i === count ? 'Where the last item ends.' : 'Where the item starts.', hex: fc });
                budget.left--;
            }
            return plural(count + 1, 'position');
        },
        positions
    );
    if (!size) return;
    r.group(
        'Items',
        'aData',
        () => {
            for (let i = 0; i < count; i++) {
                if (i >= 2000 || !budget.open) {
                    r.bytes('More items', undefined, (count - i) * size, 'The rest of the items, not shown one by one.');
                    break;
                }
                if (read) read(i);
                else r.bytes(`${item} ${n(i + 1)}`, undefined, size);
                budget.left -= 3;
            }
            return plural(count, item.toLowerCase() || 'item');
        },
        'One item for each stretch of text between two positions.'
    );
}

function bte(r: FieldReader, old: boolean, kind: 'chp' | 'pap', book: Book, i: number): void {
    const pn = old ? r.u16At(r.at) : r.u32At(r.at) & 0x3fffff;
    book.pages.push([pn, kind]);
    const note = `The 512-byte page of the WordDocument stream with this run’s ${kind === 'chp' ? 'character' : 'paragraph'} formatting: it’s at the page’s number times 512.`;
    if (old) r.u16(`Page ${n(i + 1)}`, 'pn', { note, show: (v) => `${n(v)}, at ${h(v * PAGE, 6)}` });
    else
        r.bits(
            `Page ${n(i + 1)}`,
            kind === 'chp' ? 'PnFkpChpx' : 'PnFkpPapx',
            4,
            [
                [0, 22, 'Page', 'pn', note],
                [22, 10, 'Unused', 'unused', 'Ignored.'],
            ],
            note,
            () => `${n(pn)}, at ${h(pn * PAGE, 6)}`
        );
}

function sed(r: FieldReader, book: Book): void {
    r.group(
        'Section',
        'Sed',
        () => {
            r.i16('Unused', 'fn', { note: 'Ignored.' });
            const at = r.i32('Formatting at', 'fcSepx', { note: 'Where the section’s formatting is in the WordDocument stream; -1 for none.', show: (v) => (v === -1 ? 'None' : h(v, 8)) });
            r.i16('Unused', 'fnMpr', { note: 'Ignored.' });
            r.i32('Unused', 'fcMpr', { note: 'Ignored.' });
            if (at !== -1) book.sections.push(at);
            return at === -1 ? 'No formatting of its own' : `Formatting at ${h(at, 8)}`;
        },
        'Where one section’s formatting is.'
    );
}

/** The piece table: formatting the pieces share, then where each piece of text is. */
function clx(r: FieldReader, end: number, book: Book, budget: Budget): void {
    while (r.at < end && r.u8At(r.at) === 1) {
        r.group(
            'Shared formatting',
            'Prc',
            () => {
                r.u8('Kind', 'clxt', { note: '1 for formatting pieces share.' });
                const size = r.i16('Size', 'cbGrpprl', { note: 'How many bytes the properties take.', show: bytesLabel });
                properties(r, Math.min(end, r.at + Math.max(0, size)), book, budget);
            },
            'Properties that pieces of text name, when the formatting of the piece itself changed.'
        );
    }
    if (r.at >= end) return;
    r.group(
        'Pieces',
        'Pcdt',
        () => {
            r.u8('Kind', 'clxt', { note: '2 for the list of pieces.' });
            const size = r.u32('Size', 'lcb', { note: 'How many bytes the list takes.', show: bytesLabel });
            const listEnd = Math.min(end, r.at + size);
            const count = (listEnd - r.at - 4) / 12;
            if (!Number.isInteger(count) || count < 0) return r.bytes('List', 'PlcPcd', listEnd - r.at, 'Its size isn’t a whole number of pieces: not broken down.');
            const cps: number[] = [];
            r.group(
                'Positions',
                'aCP',
                () => {
                    for (let i = 0; i <= count && i < 5000; i++)
                        cps.push(r.u32(`Position ${n(i)}`, `aCP[${i}]`, { note: i === count ? 'Where the last piece ends.' : 'Where the piece starts in the text, counting characters.' }));
                    return plural(count + 1, 'position');
                },
                'Where each piece starts in the text; the last is where the last ends.'
            );
            r.group(
                'Where the pieces are',
                'aPcd',
                () => {
                    for (let i = 0; i < count && i < 5000; i++) {
                        const raw = r.u32At(r.at + 2);
                        const compressed = !!(raw & 0x40000000);
                        const fc = raw & 0x3fffffff;
                        const at = compressed ? fc >>> 1 : fc;
                        book.pieces.push({ i, cp: cps[i] ?? 0, chars: Math.max(0, (cps[i + 1] ?? 0) - (cps[i] ?? 0)), at, compressed });
                        r.group(
                            `Piece ${n(i + 1)}`,
                            'Pcd',
                            () => {
                                r.bits(
                                    'Flags',
                                    'fNoParaLast, fR1, fDirty, fR2',
                                    2,
                                    [
                                        [0, 1, 'No paragraph mark', 'fNoParaLast', 'The piece has no paragraph mark.'],
                                        [1, 1, 'Unused', 'fR1', 'Ignored.'],
                                        [2, 1, 'Dirty', 'fDirty', 'Always 0.'],
                                        [3, 13, 'Unused', 'fR2', 'Ignored.'],
                                    ],
                                    'Whether the piece ends without a paragraph mark.'
                                );
                                r.bits(
                                    'Where',
                                    'fc',
                                    4,
                                    [
                                        [0, 30, 'Place', 'fc', 'Where the text is in the WordDocument stream: doubled, when it’s one byte to a character.', (v) => h(v, 8)],
                                        [30, 1, 'One byte each', 'fCompressed', 'The characters take a byte each, in Windows’ code page 1252; otherwise 2, in UTF-16.'],
                                        [31, 1, 'Reserved', 'r1', 'Always 0.'],
                                    ],
                                    'Where the piece’s text is, and how its characters are kept.',
                                    () => `${h(at, 8)}, ${compressed ? '1 byte each' : 'UTF-16'}`
                                );
                                r.bits(
                                    'Formatting',
                                    'prm',
                                    2,
                                    [
                                        [0, 1, 'In the shared list', 'fComplex', 'The rest names one of the shared formattings before; otherwise it’s one property itself.'],
                                        [1, 15, 'Which', 'data', 'The shared formatting’s number, or the property’s.'],
                                    ],
                                    'Formatting the piece adds, when it changed since the text was formatted.'
                                );
                                return `Characters ${n(cps[i] ?? 0)} to ${n(cps[i + 1] ?? 0)}, at ${h(at, 8)}`;
                            },
                            'Where one piece of the text is.'
                        );
                        budget.left -= 8;
                    }
                    return plural(count, 'piece');
                },
                'Where each piece of the text is, and how its characters are kept.'
            );
            return plural(count, 'piece');
        },
        'The list of pieces the text is in.'
    );
}

/** What a list of properties sets, read from the fields just made: "Bold: On; Font: Arial". */
const sets = (r: FieldReader, fallback: string) =>
    glimpse(
        r.fields
            .filter((f) => f.term?.startsWith('sprm') && f.children)
            .map((f) => `${f.name}: ${f.value}`)
            .join('; '),
        100
    ) || fallback;

/** A list of properties, to `end`. */
function properties(r: FieldReader, end: number, book: Book, budget: Budget): void {
    for (let i = 0; r.at + 2 <= end; i++) {
        if (!budget.open || i > 500) {
            r.bytes('More properties', 'grpprl', end - r.at, 'The rest of the properties, not shown one by one.');
            return;
        }
        const code = r.u16At(r.at);
        const spra = code >>> 13;
        const fixed = [1, 1, 2, 4, 2, 2, 0, 3][spra];
        let size = fixed;
        let head = 0;
        if (spra === 6) {
            // Table definitions say their size in 2 bytes, less 1; the rest in 1.
            if (code === 0xd608 || code === 0xd606) {
                size = r.u16At(r.at + 2) - 1;
                head = 2;
            } else {
                size = r.u8At(r.at + 2);
                head = 1;
                // Tab stops' size can't fit in a byte: 255 says to work it out from its lists.
                if (code === 0xc615 && size === 255) {
                    const deleted = r.u8At(r.at + 3);
                    size = 1 + deleted * 4 + 1 + r.u8At(r.at + 4 + deleted * 4) * 3;
                    head = 0;
                }
            }
        }
        if (r.at + 2 + head + size > end) {
            r.bytes('Cut short', 'Prl', end - r.at, 'A property whose value runs past the end of the list.');
            return;
        }
        const [term, name, note] = SPRMS.get(code) ?? [undefined, `Property ${h(code, 4)}`, 'A property this app doesn’t know.'];
        r.group(
            name,
            term,
            () => {
                r.bits('Code', 'sprm', 2, SPRM_PARTS, 'Which property it is, what it formats, and how big its value is.', (v) => h(v, 4));
                if (head === 2) r.u16('Value’s size', 'cb', { note: 'How many bytes its value takes, plus 1.' });
                else if (head === 1) r.u8('Value’s size', 'cb', { note: 'How many bytes its value takes.' });
                return operand(r, code, size, term ?? '', book);
            },
            note
        );
        budget.left -= 6;
    }
    if (r.at < end) r.bytes('Left over', undefined, end - r.at, 'Less than a property: ignored.');
}

/** A property's value, read and said. */
function operand(r: FieldReader, code: number, size: number, term: string, book: Book): string {
    const note = 'The property’s value.';
    if (code === 0x6a03 || code === 0x680e) {
        const at = r.u32('Picture at', 'operand', { note: 'Where the picture is in the Data stream.', hex: true });
        book.pictures.push(at);
        return `At ${h(at, 8)} in Data`;
    }
    if (size === 1) {
        const v = r.u8At(r.at);
        const words =
            (code >>> 10) & 7
                ? code >>> 13 === 0 && ((code >>> 10) & 7) === 2
                    ? TOGGLE
                    : code === 0x2403 || code === 0x2461
                      ? JUSTIFY
                      : code === 0x2a3e
                        ? UNDERLINE
                        : code === 0x2a42 || code === 0x2a0c
                          ? COLORS
                          : code === 0x3009
                            ? BREAKS
                            : null
                : null;
        if (words) return words[r.pick('Value', 'operand', 1, words, note)] ?? n(v);
        // The rest named "F" (sprmCFBold, sprmPFKeep) are on or off.
        if (/^sprm[CPST]F/.test(term)) return YES_NO[r.pick('Value', 'operand', 1, YES_NO, 'On (1) or off (0).')] ?? n(v);
        return n(r.u8('Value', 'operand', { note }));
    }
    if (size === 2) {
        const kind = (code >>> 10) & 7;
        if (/Lid/.test(term)) return language(r.u16('Value', 'operand', { note: 'A language, by its Windows language number.', show: language }));
        if (code === 0x4a43 || code === 0x4a61 || code === 0x484b) return `${r.u16('Value', 'operand', { note: 'In half-points.', show: (v) => `${v / 2} points` }) / 2} points`;
        if (code === 0x4a4f || code === 0x4a50 || code === 0x4a51 || code === 0x4a5e) {
            const v = r.u16('Value', 'operand', { note: 'Which of the document’s fonts, counting from 0.', show: (x) => book.fonts[x] ?? `Font ${n(x)}` });
            return book.fonts[v] ?? `Font ${n(v)}`;
        }
        if (code === 0x4600 || code === 0x4a30 || code === 0x563a) {
            const v = r.u16('Value', 'operand', { note: 'Which of the document’s styles, counting from 0.', show: (x) => book.styles[x] ?? `Style ${n(x)}` });
            return book.styles[v] ?? `Style ${n(v)}`;
        }
        if (/D[xy]a|[XY]a|Dza|Dx[ac]|Dy[al]/.test(term) && kind !== 2) {
            const v = r.i16('Value', 'operand', {
                note: 'In twips, twentieths of a point: 1,440 to an inch.',
                show: (x) => `${n(x)} twips (${(x / 1440).toLocaleString('en-US', { maximumFractionDigits: 2 })} in)`,
            });
            return `${(v / 1440).toLocaleString('en-US', { maximumFractionDigits: 2 })} in`;
        }
        return n(r.u16('Value', 'operand', { note }));
    }
    if (size === 4) return h(r.u32('Value', 'operand', { note, hex: true }), 8);
    r.bytes('Value', 'operand', size, note);
    return bytesLabel(size);
}

/** A 512-byte page of formatting: where its runs start, then their properties, then how many runs there are. */
function formattingPage(word: Uint8Array, from: number, kind: 'chp' | 'pap', old: boolean, book: Book, budget: Budget): Field {
    const r = new FieldReader(word.subarray(0, from + PAGE), from);
    const count = r.u8At(from + PAGE - 1);
    const chp = kind === 'chp';
    const bx = chp ? 1 : old ? 7 : 13;
    const top = from + (count + 1) * 4 + count * bx;
    if (top > from + PAGE - 1) {
        r.bytes('Contents', undefined, PAGE, `It says it has ${n(count)} runs, more than fit on a page: not broken down.`);
        return { ...field(chp ? 'Character formatting’s page' : 'Paragraph formatting’s page', from, PAGE, plural(count, 'run'), undefined, chp ? 'ChpxFkp' : 'PapxFkp'), children: r.fields };
    }
    r.group(
        'Where runs start',
        'rgfc',
        () => {
            for (let i = 0; i <= count; i++)
                r.u32(`Run ${n(i + 1)}`, `rgfc[${i}]`, { note: i === count ? 'Where the last run ends, in this stream.' : 'Where the run starts, in this stream.', hex: true });
            return plural(count + 1, 'place');
        },
        'Where each run of text starts in the WordDocument stream; the last is where the last ends.'
    );
    const offsets: number[] = [];
    r.group(
        'Where their formatting is',
        chp ? 'rgb' : 'rgbx',
        () => {
            for (let i = 0; i < count; i++) {
                const v = r.u8(`Run ${n(i + 1)}`, chp ? `rgb[${i}]` : `rgbx[${i}].bOffset`, {
                    note: 'Where its formatting is on this page, in 2-byte steps; 0 for none.',
                    show: (x) => (x ? `At ${n(x * 2)}` : 'None'),
                });
                if (!chp) r.bytes('Unused', `rgbx[${i}].reserved`, bx - 1, 'Ignored: Word kept the paragraph’s height here.');
                if (v) offsets.push(v * 2);
            }
            return plural(count, 'run');
        },
        'Where each run’s formatting is on this page.'
    );
    const fields = r.fields;
    for (const at of [...new Set(offsets)].sort((a, b) => a - b)) {
        const p = from + at;
        if (p < top || p >= from + PAGE - 1) continue;
        const q = new FieldReader(word.subarray(0, from + PAGE - 1), p);
        if (chp) {
            q.group(
                'Character formatting',
                'Chpx',
                () => {
                    const size = q.u8('Size', 'cb', { note: 'How many bytes the properties take.', show: bytesLabel });
                    const end = Math.min(from + PAGE - 1, q.at + size);
                    if (old) q.bytes('Properties', 'grpprl', end - q.at, OLD_PROPERTIES);
                    else properties(q, end, book, budget);
                    return old ? plural(size, 'byte') : sets(q, 'Nothing set');
                },
                'The properties of the runs that point here.'
            );
        } else {
            q.group(
                'Paragraph formatting',
                'PapxInFkp',
                () => {
                    const cb = q.u8('Size', 'cb', { note: 'Half the size of what follows, plus 1; 0 when the next byte says it instead.' });
                    const size = cb ? 2 * cb - 1 : 2 * q.u8('Size', 'cb’', { note: 'Half the size of what follows.' });
                    const end = Math.min(from + PAGE - 1, q.at + size);
                    if (old) q.bytes('Style and properties', 'grpprl', end - q.at, OLD_PROPERTIES);
                    else {
                        const istd = q.u16('Style', 'istd', { note: 'Which of the document’s styles the paragraph has, counting from 0.', show: (x) => book.styles[x] ?? `Style ${n(x)}` });
                        properties(q, end, book, budget);
                        const style = quoted(book.styles[istd] ?? `Style ${n(istd)}`);
                        const more = sets(q, '');
                        return more ? `${style}; ${more}` : style;
                    }
                },
                'The style and properties of the paragraphs that point here.'
            );
        }
        fields.push(...q.fields);
    }
    fields.push(field('Runs', from + PAGE - 1, 1, n(count), 'How many runs of text the page has formatting for.', chp ? 'crun' : 'cpara', count));
    const filled = tile(word.subarray(0, from + PAGE), fields).filter((f) => f.offset >= from);
    for (const f of filled)
        if (f.name === 'Not referred to' || (f.name === 'Zeros' && f.length > 1)) Object.assign(f, { name: 'Unused', note: 'Space on the page no run’s formatting uses.' });
        else if (f.name === 'Zeros') Object.assign(f, { name: 'Padding', note: 'Makes the next formatting start on an even byte.' });
    return {
        ...field(
            chp ? 'Character formatting’s page' : 'Paragraph formatting’s page',
            from,
            PAGE,
            plural(count, 'run'),
            chp ? 'Character formatting for runs of text: bold, fonts, sizes and the rest.' : 'Paragraph formatting for runs of paragraphs: styles, indents, spacing and the rest.',
            chp ? 'ChpxFkp' : 'PapxFkp'
        ),
        children: filled,
    };
}

/** The fonts: each an FFN, its size first. */
function fonts(r: FieldReader, end: number, book: Book, old: boolean, budget: Budget): void {
    if (old) {
        // Word 6.0's and 95's: the table's whole size in 2 bytes, then each font's size less 1, and its name in bytes.
        r.u16('Size', undefined, { note: 'How many bytes the list takes.', show: bytesLabel });
    } else {
        r.u16('Fonts', 'cData', { note: 'How many fonts follow.' });
        r.u16('Extra’s size', 'cbExtra', { note: 'Always 0.' });
    }
    for (let i = 0; r.at < end && i < 2000 && budget.open; i++) {
        const size = r.u8At(r.at) + 1;
        const stop = Math.min(end, r.at + size);
        let name = '';
        r.group(
            `Font ${n(i)}`,
            'FFN',
            () => {
                r.u8('Size', 'cchData', { note: 'How many bytes the font takes, less 1.' });
                r.bits('Family', 'ffid', 1, [
                    [0, 2, 'Pitch', 'prq', 'Whether its letters are all one width.', { 0: 'As usual', 1: 'Fixed', 2: 'Varies' }],
                    [2, 1, 'TrueType', 'fTrueType', 'It’s a TrueType font.'],
                    [4, 3, 'Family', 'ff', 'What kind of font it is.', { 0: 'Not said', 1: 'Serif', 2: 'Sans serif', 3: 'Monospace', 4: 'Script', 5: 'Decorative' }],
                ], 'Its family, and whether it’s TrueType.'); // prettier-ignore
                r.i16('Weight', 'wWeight', { note: 'How heavy it is: 400 is normal, 700 bold.' });
                r.u8('Character set', 'chs', { note: 'Which characters it has: 0 for Windows’ Western set, 2 for symbols.' });
                const alt = r.u8('Other name at', 'ixchSzAlt', { note: 'Where another name for it starts in the name, in characters; 0 for none.' });
                if (old) {
                    name = r.string('Name', 'xszFfn', stop, 'The font’s name, ending in 0.');
                    if (r.at < stop) r.bytes('Other name', 'xszAlt', stop - r.at, 'Another name for it, to use when it’s missing.');
                } else {
                    r.bytes('Look', 'panose', 10, 'A PANOSE number: what the letters look like, so a font like it can stand in.');
                    r.bytes('Character ranges', 'fs', 24, 'Which Unicode ranges and code pages it covers (a FONTSIGNATURE).');
                    const chars = Math.max(0, (stop - r.at) >> 1);
                    const all = wideText(r.data.subarray(r.at, r.at + chars * 2));
                    name = all.split('\0')[0];
                    const first = Math.min(chars, alt && alt < chars ? alt : name.length + 1);
                    r.utf16('Name', 'xszFfn', first, 'The font’s name, in UTF-16, ending in 0.');
                    if (r.at + 2 <= stop) r.utf16('Other name', 'xszAlt', (stop - r.at) >> 1, 'Another name for it, to use when it’s missing.');
                }
                if (r.at < stop) r.bytes('Left over', undefined, stop - r.at, 'Past the font’s name: ignored.');
                return quoted(name);
            },
            'One of the document’s fonts.'
        );
        book.fonts.push(name);
        budget.left -= 10;
        r.at = stop;
    }
}

/** The style sheet: its header, then each style. */
function styles(r: FieldReader, end: number, book: Book, budget: Budget): void {
    // The names first: a style can be based on one after it.
    {
        const d = r.data;
        let at = r.at + 2 + r.u16At(r.at);
        const count = r.u16At(r.at + 2);
        const base = r.u16At(r.at + 4);
        for (let i = 0; i < count && at + 2 <= end && i < 4000; i++) {
            const size = r.u16At(at);
            const name = at + 2 + base + 2 <= end && size ? Math.min(r.u16At(at + 2 + base), Math.max(0, (end - at - 4 - base) >> 1)) : 0;
            if (name) book.styles[i] = wideText(d.subarray(at + 4 + base, at + 4 + base + name * 2)).split(',')[0];
            at += 2 + size;
        }
    }
    let count = 0;
    let base = 10;
    r.group(
        'Header',
        'LPStshi',
        () => {
            const size = r.u16('Size', 'cbStshi', { note: 'How many bytes the header takes.', show: bytesLabel });
            const stop = Math.min(end, r.at + size);
            count = r.u16('Styles', 'cstd', { note: 'How many styles there are, empty ones too.' });
            base = r.u16('Style’s fixed part', 'cbSTDBaseInFile', { note: 'How many bytes each style’s fixed part takes: 10, or 18 from Word 2000 on.', show: bytesLabel });
            r.bits(
                'Flags',
                'fStdStylenamesWritten',
                2,
                [[0, 1, 'Names kept', 'fStdStylenamesWritten', 'The built-in styles’ names are kept. Always 1.']],
                'Whether the built-in styles’ names are kept.'
            );
            const known = r.u16('Built-in styles known', 'stiMaxWhenSaved', { note: 'One more than the highest built-in style the version that saved it knows.' });
            r.u16('Fixed places', 'istdMaxFixedWhenSaved', { note: 'How many styles at the start have fixed places: 15.' });
            r.u16('Names’ version', 'nVerBuiltInNamesWhenSaved', { note: 'The version of the built-in styles’ names.' });
            for (const [name, term] of [
                ['Font', 'ftcAsci'],
                ['East Asian font', 'ftcFE'],
                ['Other font', 'ftcOther'],
            ])
                r.i16(name, term, { note: 'The font text has when nothing else says, by its place among the document’s fonts.', show: (v) => book.fonts[v] ?? `Font ${n(v)}` });
            if (r.at + 2 <= stop) r.i16('Right-to-left font', 'ftcBi', { note: 'The font right-to-left text has when nothing else says.', show: (v) => book.fonts[v] ?? `Font ${n(v)}` });
            if (r.at + 2 <= stop)
                r.group(
                    'Built-in styles’ settings',
                    'StshiLsd',
                    () => {
                        const size = r.u16('Each one’s size', 'cbLSD', { note: 'How many bytes each style’s settings take: 4.', show: bytesLabel });
                        if (size !== 4) return;
                        for (let i = 0; i < known && r.at + 4 <= stop && i < 4096; i++) {
                            if (!budget.open) break;
                            r.bits(
                                STYLES[i] ?? `Built-in style ${n(i)}`,
                                `mpstiilsd[${i}]`,
                                4,
                                [
                                    [0, 1, 'Locked', 'fLocked', 'It can’t be applied while formatting is locked.'],
                                    [1, 1, 'Hidden', 'fSemiHidden', 'It isn’t listed among the styles.'],
                                    [2, 1, 'Shown once used', 'fUnhideWhenUsed', 'It’s listed once something uses it.'],
                                    [3, 1, 'Quick style', 'fQFormat', 'It’s in the gallery of quick styles.'],
                                    [4, 12, 'Order', 'iPriority', 'Where it comes in lists of styles.'],
                                    [16, 16, 'Reserved', 'fReserved', 'Always 0.'],
                                ],
                                'How the built-in style behaves when it’s first used: whether it’s hidden or locked, and where it’s listed.',
                                (v) => [...['Locked', 'Hidden', 'Shown once used', 'Quick style'].filter((_, b) => v & (1 << b)), `order ${n((v >>> 4) & 0xfff)}`].join(', ')
                            );
                            budget.left -= 7;
                        }
                        return plural(known, 'style');
                    },
                    'How each of Word’s own styles behaves when the document first uses it ([MS-DOC] 2.9.275).'
                );
            if (r.at < stop) r.bytes('Reserved', 'StshiB', stop - r.at, 'Ignored.');
            r.at = stop;
            return plural(count, 'style');
        },
        'How many styles there are, and the fonts text has when nothing else says.'
    );
    for (let i = 0; i < count && r.at + 2 <= end && i < 4000; i++) {
        const size = r.u16At(r.at);
        const stop = Math.min(end, r.at + 2 + size);
        if (!budget.open) {
            r.bytes('More styles', undefined, end - r.at, 'The rest of the styles, not shown one by one.');
            return;
        }
        let name = '';
        r.group(
            size ? `Style ${n(i)}` : `Style ${n(i)} (empty)`,
            'LPStd',
            () => {
                r.u16('Size', 'cbStd', { note: 'How many bytes the style takes; 0 for an empty place.', show: bytesLabel });
                if (!size) return 'Empty';
                const kind = r.u16At(r.at + 2) & 15;
                r.bits('Which', 'sti, fScratch, fInvalHeight, fHasUpe, fMassCopy', 2, [
                    [0, 12, 'Built-in style', 'sti', 'Which of Word’s own styles it is; 4,094 for one of the document’s own.', (v) => STYLES[v] ?? `Built-in style ${n(v)}`],
                    [12, 1, 'Unused', 'fScratch', 'Ignored.'],
                    [13, 1, 'Heights out of date', 'fInvalHeight', 'Paragraphs’ kept heights are to be ignored.'],
                    [14, 1, 'Unused', 'fHasUpe', 'Ignored.'],
                    [15, 1, 'Unused', 'fMassCopy', 'Ignored.'],
                ], 'Which built-in style it is, if any.', (v) => STYLES[v & 0xfff] ?? `Built-in style ${n(v & 0xfff)}`); // prettier-ignore
                r.bits('Kind and base', 'stk, istdBase', 2, [
                    [0, 4, 'Kind', 'stk', 'What it formats.', STYLE_KINDS],
                    [4, 12, 'Based on', 'istdBase', 'The style it’s based on, by its place here; 4,095 for none.', (v) => (v === 0xfff ? 'None' : (book.styles[v] ?? `Style ${n(v)}`))],
                ], 'What kind of style it is, and which it’s based on.', (v) => `${STYLE_KINDS[v & 15] ?? 'Unknown kind'}, ${v >>> 4 === 0xfff ? 'based on none' : `based on ${quoted(book.styles[v >>> 4] ?? `Style ${n(v >>> 4)}`)}`}`); // prettier-ignore
                r.bits('Formatting and next', 'cupx, istdNext', 2, [
                    [0, 4, 'Formatting parts', 'cupx', 'How many lists of properties it has.'],
                    [4, 12, 'Next style', 'istdNext', 'The style the next paragraph gets, by its place here.', (v) => book.styles[v] ?? `Style ${n(v)}`],
                ], 'How many lists of properties it has, and the style after it.', (v) => `${plural(v & 15, 'list')}, then ${quoted(book.styles[v >>> 4] ?? `Style ${n(v >>> 4)}`)}`); // prettier-ignore
                r.u16('Size without formatting', 'bchUpe', { note: 'How many bytes the style takes before its formatting.', show: bytesLabel });
                r.u16('Flags', 'grfstd', { note: 'Whether it’s hidden, locked, quick, redefined when used, and the rest.', hex: true });
                if (base >= 18) r.bytes('More', 'StdfPost2000', base - 10, 'Its linked style, the editing session that made it, and its place in lists of styles.');
                const chars = r.u16('Name’s length', 'xstzName.cch', { note: 'How many characters its name has.' });
                name = r.utf16('Name', 'xstzName.rgtchar', Math.min(chars, Math.max(0, (stop - r.at) >> 1)), 'The style’s name, then any other names, with commas between.');
                if (r.at + 2 <= stop) r.u16('End', 'xstzName.chTerm', { note: 'A 0 after the name.' });
                for (let u = 0; r.at + 2 <= stop && u < 3; u++) {
                    const cb = r.u16('Formatting’s size', `grLPUpxSw[${u}].cbUpx`, { note: 'How many bytes the next list of properties takes.', show: bytesLabel });
                    const upxEnd = Math.min(stop, r.at + cb);
                    if (kind === 1 && u === 0 && cb >= 2) r.u16('Style', 'istd', { note: 'The style’s own place, again.' });
                    properties(r, upxEnd, book, budget);
                    if (cb & 1 && r.at < stop) r.u8('Padding', undefined, { note: 'Makes the next list start on an even byte.' });
                }
                if (r.at < stop) r.bytes('Left over', undefined, stop - r.at, 'Past its formatting: ignored.');
                return `${quoted(name.split(',')[0])}, ${(STYLE_KINDS[kind] ?? 'unknown').toLowerCase()}`;
            },
            'One of the document’s styles.'
        );
        book.styles[i] = name.split(',')[0];
        r.at = stop;
    }
}

/** A string table: each string with its length first. Word 6.0's and 95's start with their size, not how many. */
function sttb(r: FieldReader, end: number, what: string, associated: boolean, budget: Budget, old: boolean): void {
    const wide = !old && r.u16At(r.at) === 0xffff;
    if (wide) r.u16('Unicode', 'fExtend', { note: '0xFFFF: the strings are in UTF-16, their lengths in 2 bytes.', hex: true });
    let count = 0xffff;
    let extra = 0;
    if (old) r.u16('Size', undefined, { note: 'How many bytes the table takes, these 2 too.', show: bytesLabel });
    else {
        count = r.u16('Strings', 'cData', { note: 'How many strings follow.' });
        extra = r.u16('Extra’s size', 'cbExtra', { note: 'How many bytes of data follow each string.' });
    }
    for (let i = 0; i < count && r.at < end && i < 5000; i++) {
        if (!budget.open) {
            r.bytes('More strings', undefined, end - r.at, 'The rest of the strings, not shown one by one.');
            return;
        }
        const label = associated ? (ASSOCIATED[i] ?? `String ${n(i)}`) : `String ${n(i + 1)}`;
        r.group(
            label,
            `Data[${i}]`,
            () => {
                const chars = wide ? r.u16('Length', 'cchData', { note: 'How many characters it has.' }) : r.u8('Length', 'cchData', { note: 'How many characters it has.' });
                const text = wide ? r.utf16('Text', 'Data', Math.min(chars, (end - r.at) >> 1), what) : r.fixed('Text', 'Data', Math.min(chars, end - r.at), what);
                if (extra) r.bytes('Extra', 'ExtraData', Math.min(extra, end - r.at), 'Data that goes with the string.');
                return text ? quoted(glimpse(text)) : '(empty)';
            },
            what
        );
        budget.left -= 4;
    }
}

/** The names of comments' authors: each with its length first. */
function names(r: FieldReader, end: number, budget: Budget): void {
    for (let i = 0; r.at + 2 <= end && i < 0x7fff && budget.open; i++) {
        r.group(
            `Author ${n(i + 1)}`,
            'Xst',
            () => {
                const chars = r.u16('Length', 'cch', { note: 'How many characters the name has.' });
                return quoted(r.utf16('Name', 'rgtchar', Math.min(chars, (end - r.at) >> 1), 'The author’s name, in UTF-16.'));
            },
            'The name of someone who wrote a comment.'
        );
        budget.left -= 3;
    }
}

/** The drawings: the group of what drawings share, then each drawing, after a byte for where it is. */
function drawings(r: FieldReader, end: number, budget: Budget, book: Book): void {
    const one = () => {
        if (r.at + 8 > end) return false;
        const size = r.u32At(r.at + 4);
        const stop = Math.min(end, r.at + 8 + size);
        r.fields.push(...readOfficeArt(r.data, r.at, stop, budget, 0, book.art, book.delayed));
        r.at = stop;
        return true;
    };
    one();
    while (r.at + 9 <= end && budget.open) {
        r.pick('For', 'dgglbl', 1, { 0: 'The main text', 1: 'Headers and footers' }, 'Which part of the document the drawing’s shapes are in.');
        if (!one()) break;
    }
}

/** A picture in the Data stream: its header, then its shape and picture as drawing records. */
function picture(data: Uint8Array, at: number, budget: Budget, pictures: ArtPicture[]): Field {
    const size = Math.max(0x44, Math.min(data.length - at, new FieldReader(data, at).u32At(at)));
    const end = at + size;
    const r = new FieldReader(data.subarray(0, end), at);
    let kind = 0;
    r.group(
        'Header',
        'PICF',
        () => {
            r.i32('Size', 'lcb', { note: 'How many bytes the picture takes, with this header.', show: bytesLabel });
            r.u16('Header’s size', 'cbHeader', { note: 'Always 68.', show: bytesLabel });
            kind = r.pick('Kind', 'mfpf.mm', 2, { 0x64: 'A shape', 0x66: 'A shape from a file', 8: 'A metafile (Word 6.0 and 95)' }, 'How the picture is kept.');
            r.u16('Unused', 'mfpf.xExt', { note: 'Ignored.' });
            r.u16('Unused', 'mfpf.yExt', { note: 'Ignored.' });
            r.u16('Unused', 'mfpf.swHMF', { note: 'Always 0.' });
            r.bytes('Unused', 'innerHeader', 14, 'Ignored.');
            r.i16('Width', 'picmid.dxaGoal', { note: 'Its width before it’s cropped or scaled, in twips.', show: (v) => `${(v / 1440).toLocaleString('en-US', { maximumFractionDigits: 2 })} in` });
            r.i16('Height', 'picmid.dyaGoal', { note: 'Its height before it’s cropped or scaled, in twips.', show: (v) => `${(v / 1440).toLocaleString('en-US', { maximumFractionDigits: 2 })} in` });
            r.u16('Width’s scale', 'picmid.mx', { note: 'How much it’s stretched across, in tenths of a percent.', show: (v) => `${v / 10}%` });
            r.u16('Height’s scale', 'picmid.my', { note: 'How much it’s stretched down, in tenths of a percent.', show: (v) => `${v / 10}%` });
            r.bytes('Unused', 'picmid.dxaReserved1 to fReserved', 9, 'Ignored.');
            r.u8('Bits per pixel', 'picmid.bpp', { note: 'Ignored.' });
            r.bytes('Borders (old)', 'picmid.brcTop80 to brcRight80', 16, 'Its borders, as Word 97 kept them.');
            r.bytes('Unused', 'picmid.dxaReserved3, dyaReserved3', 4, 'Ignored.');
            r.u16('Unused', 'cProps', { note: 'Always 0.' });
        },
        'How big the picture is, and how it’s kept.'
    );
    if (kind === 0x66 && r.at < end) {
        const chars = r.u8('Path’s length', 'cchPicName', { note: 'How many characters the path has.' });
        r.fixed('Path', 'stPicName', Math.min(chars, end - r.at), 'Where the picture came from.');
    }
    if (r.at < end) {
        if (kind === 0x64 || kind === 0x66) r.fields.push(...readOfficeArt(data, r.at, end, budget, 0, pictures));
        else r.bytes('Picture', 'picture', end - r.at, 'The picture’s data, as it is.');
    }
    return {
        ...field('Picture', at, size, bytesLabel(size), 'A picture in the text: its header, then its shape and the picture.', 'PICFAndOfficeArtData'),
        children: tile(data.subarray(0, end), r.fields).filter((f) => f.offset >= at),
    };
}
