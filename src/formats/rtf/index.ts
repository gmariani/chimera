import { bytesLabel, field } from '../../core/bytes';
import type { DocumentLink, DocumentPicture, Entry, Field, FormatParser, Parsed, Preview, TableRow } from '../../core/types';
import bmp from '../bmp';
import { decoder } from '../cfb/properties';
import { CHARSETS } from '../charsets';
import { dibToBmp } from '../dib';
import jpeg from '../jpeg';
import png from '../png';
import { DocumentBuilder, plainChar, plainPara, type CharFormat, type Font, type ParaFormat } from './document';
import { compoundClass, linkedUrl, readOle1, readPackage, RUNS } from './ole1';
import { sniffRtf } from './sniff';
import { outline } from './outline';
import { isSymbolFont, symbolText } from '../metafile/symbols';
import { MetafileDrawer } from '../metafile/inside';
import { WORDS } from './words';

/**
 * RTF, Rich Text Format: Microsoft's text format for exchanging documents (1987 to 2008), which Word opens under .doc
 * as well. It's 7-bit text: groups in braces, control words (a backslash, letters, maybe a number, and a space or not),
 * control symbols (a backslash and one character; \'hh is a byte in hex), and text. The first word of a group can make
 * it a destination, whose text is something other than the document's: the font table, the colors, the document's
 * information, a picture's data in hex, an object's (\objdata), a field's instruction. Destinations marked \* are
 * skipped by a reader that doesn't know them.
 *
 * RTF documents are a common way to send exploits: an object Word starts (an Equation Editor equation, a link that
 * fetches a file), a file in an icon (a Package), a field that runs a program (DDE), a template fetched from elsewhere.
 * They're said here, and objects' data is pulled out. Word is lenient: it opens a file starting "{\rt" whatever follows,
 * skips anything in an object's hex that isn't hex, and ignores what follows the document's last brace; exploit
 * documents rely on all of it to slip past scanners, so each is called out.
 *
 * See Microsoft's "Rich Text Format (RTF) Specification", version 1.9.1 (2008). Didier Stevens's rtfdump (public
 * domain) reads the same groups, hex and objects, and was the check.
 */

/** Destinations read here, and what they are in words. */
const DESTINATIONS: Record<string, string> = {
    fonttbl: 'Fonts',
    colortbl: 'Colors',
    stylesheet: 'Styles',
    info: 'Document information',
    pict: 'Picture',
    object: 'Object',
    objdata: 'Object data',
    objclass: 'Object class',
    objname: 'Object name',
    result: 'What an object shows',
    field: 'Field',
    fldinst: 'Field instruction',
    fldrslt: 'Field result',
    header: 'Header',
    headerl: 'Header',
    headerr: 'Header',
    headerf: 'Header',
    footer: 'Footer',
    footerl: 'Footer',
    footerr: 'Footer',
    footerf: 'Footer',
    footnote: 'Footnote',
    annotation: 'Comment',
    listtable: 'Lists',
    listoverridetable: 'List overrides',
    generator: 'Program',
    themedata: 'Theme',
    colorschememapping: 'Color scheme',
    datastore: 'Data store',
    latentstyles: 'Built-in styles',
    rsidtbl: 'Revision IDs',
    xmlnstbl: 'XML namespaces',
    shp: 'Shape',
    shpinst: 'Shape’s properties',
    shptxt: 'Shape’s text',
    shppict: 'Shape’s picture',
    nonshppict: 'Picture for older readers',
    template: 'Template',
    title: 'Title',
    subject: 'Subject',
    author: 'Author',
    operator: 'Last saved by',
    company: 'Company',
    manager: 'Manager',
    category: 'Category',
    keywords: 'Keywords',
    comment: 'Comments',
    doccomm: 'Comments',
    hlinkbase: 'Base for links',
    creatim: 'Created',
    revtim: 'Last saved',
    printim: 'Last printed',
    buptim: 'Backed up',
    userprops: 'Own properties',
    docvar: 'Document variable',
    pgdsctbl: 'Page styles',
    revtbl: 'Authors of changes',
    filetbl: 'Files',
    mmathPr: 'Equation settings',
    pnseclvl: 'Numbering',
    bkmkstart: 'Bookmark start',
    bkmkend: 'Bookmark end',
    ftnsep: 'Footnote separator',
};
/** Information whose text is kept, by its destination. */
const INFO_TEXT = new Set(['title', 'subject', 'author', 'operator', 'company', 'manager', 'category', 'keywords', 'comment', 'doccomm', 'hlinkbase']);
const INFO_TIME = new Set(['creatim', 'revtim', 'printim', 'buptim']);
/** Destinations whose text isn't the document's, and isn't kept. */
const SKIPPED = new Set([
    'stylesheet',
    'header',
    'headerl',
    'headerr',
    'headerf',
    'footer',
    'footerl',
    'footerr',
    'footerf',
    'footnote',
    'annotation',
    'listtable',
    'listoverridetable',
    'themedata',
    'colorschememapping',
    'datastore',
    'latentstyles',
    'rsidtbl',
    'xmlnstbl',
    'shpinst',
    'nonshppict',
    'userprops',
    'docvar',
    'pgdsctbl',
    'revtbl',
    'filetbl',
    'mmathPr',
    'pnseclvl',
    'bkmkstart',
    'bkmkend',
    'ftnsep',
    'objname',
    'info',
    'xe',
    'tc',
    'txe',
    'atnid',
    'atnauthor',
    'atndate',
    'atnref',
]);

const FAMILIES: Record<string, Font['family']> = { froman: 'serif', fswiss: 'sans-serif', fmodern: 'monospace', fscript: 'cursive', fdecor: 'fantasy' };
/** Control words that are a character, and the character. */
const SYMBOLS: Record<string, string> = {
    emdash: '—',
    endash: '–',
    emspace: ' ',
    enspace: ' ',
    qmspace: ' ',
    bullet: '•',
    lquote: '‘',
    rquote: '’',
    ldblquote: '“',
    rdblquote: '”',
    zwj: '‍',
    zwnj: '‌',
    ltrmark: '‎',
    rtlmark: '‏',
};
/** Class IDs of objects exploit documents use, as a compound file's root gives them. */
const CLASS_IDS: Record<string, string> = {
    '{0002CE02-0000-0000-C000-000000000046}': 'Equation.3',
    '{0003000C-0000-0000-C000-000000000046}': 'Package',
    '{00000300-0000-0000-C000-000000000046}': 'OLE2Link',
    '{00020906-0000-0000-C000-000000000046}': 'Word.Document.8',
    '{00020820-0000-0000-C000-000000000046}': 'Excel.Sheet.8',
    '{F20DA720-C02F-11CE-927B-0800095AE340}': 'Package',
};

/** Bytes, gathered a few at a time. */
class Bytes {
    data = new Uint8Array(256);
    length = 0;
    push(b: number) {
        if (this.length === this.data.length) {
            const bigger = new Uint8Array(this.data.length * 2);
            bigger.set(this.data);
            this.data = bigger;
        }
        this.data[this.length++] = b;
    }
    pushAll(bytes: Uint8Array) {
        for (const b of bytes) this.push(b);
    }
    get bytes() {
        return this.data.subarray(0, this.length);
    }
}

/** Hex data (a picture's, an object's) with what else is mixed into it. */
class Hex {
    readonly out = new Bytes();
    private high = -1;
    /** Characters that aren't hex digits or white space, and control words, mixed in. */
    junk = 0;
    binary = 0;
    text(data: Uint8Array, from: number, to: number) {
        for (let i = from; i < to; i++) {
            const c = data[i];
            const v = c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x61 && c <= 0x66 ? c - 0x57 : c >= 0x41 && c <= 0x46 ? c - 0x37 : -1;
            if (v < 0) {
                if (c !== 0x20 && c !== 0x0d && c !== 0x0a && c !== 0x09) this.junk++;
                continue;
            }
            if (this.high < 0) this.high = v;
            else {
                this.out.push((this.high << 4) | v);
                this.high = -1;
            }
        }
    }
    bin(bytes: Uint8Array) {
        this.binary += bytes.length;
        this.out.pushAll(bytes);
    }
    get odd() {
        return this.high >= 0;
    }
}

interface Picture {
    kind: string;
    hex: Hex;
    /** The size to show it at, in points, before it's scaled; 0 when it doesn't say. */
    width: number;
    height: number;
    /** Its size in its own units: hundredths of a millimeter for a metafile. */
    ownWidth: number;
    ownHeight: number;
    /** In percent. */
    scaleX: number;
    scaleY: number;
    at: number;
}

interface RtfObject {
    /** Whether it's in the text shown. */
    shown: boolean;
    at: number;
    kind: string;
    className: string;
    update: boolean;
    hex: Hex | null;
    resultShown: boolean;
}

interface RtfField {
    instruction: string;
    /** A SYMBOL field's character, shown in place of its result. */
    symbol: string | null;
    /** Whether its result (or its symbol) has been shown. */
    done: boolean;
    link: DocumentLink | undefined;
    /** Whether it's in the text shown (not a header, a footer, a style). */
    shown: boolean;
}

type Dest = 'body' | 'skip' | 'fonttbl' | 'colortbl' | 'info-text' | 'info-time' | 'pict' | 'object' | 'objclass' | 'objdata' | 'field' | 'fldinst' | 'generator' | 'template' | 'shape';

interface Group {
    at: number;
    dest: Dest;
    /** Which destination word made it one, when one did. */
    name: string | null;
    char: CharFormat;
    uc: number;
    /** Whether a control word has been seen in it yet: the first can make it a destination. */
    started: boolean;
    star: boolean;
    depth: number;
    picture: Picture | null;
    object: RtfObject | null;
    rtfField: RtfField | null;
    /** Text gathered for its destination. */
    text: string[] | null;
}

const parser: FormatParser = {
    parse(data) {
        if (!sniffRtf(data)) throw new Error('This isn’t RTF: it doesn’t start with “{\\rt”.');
        const warnings: string[] = [];
        const ascii = (from: number, to: number) => String.fromCharCode(...data.subarray(from, Math.min(to, from + 64)));
        // NeXT's and Apple's editors wrote \rtf0: as real files have it.
        if (!/^\{\\rtf[01](?![a-z])/i.test(ascii(0, 7)))
            warnings.push(
                `It starts “${ascii(0, Math.max(6, data.indexOf(0x5c, 1) > 0 ? Math.min(12, data.length) : 6)).replace(/[^\x20-\x7e]/g, '·')}”, not “{\\rtf1”: Word reads no more than “{\\rt” and opens it anyway, which lets a file slip past what looks for “{\\rtf1”.`
            );

        let codePage = 1252;
        const fonts = new Map<number, Font>();
        const colors: string[] = [];
        let color: [number, number, number] | null = null;
        let font: { id: number; name: string[]; family?: Font['family']; codePage: number } | null = null;
        const doc = new DocumentBuilder(fonts, colors);
        const info = new Map<string, string>();
        let generator = '';
        let template = '';
        const pictures: Picture[] = [];
        const objects: RtfObject[] = [];
        const rtfFields: RtfField[] = [];
        let defaultFont = 0;
        let para: ParaFormat = plainPara();
        let skipChars = 0;
        let deepest = 0;
        let time: Record<string, number> = {};

        const stack: Group[] = [];
        let end = -1;
        // Bytes in a code page, waiting to be decoded together (two-byte code pages split a character across \'hh pairs).
        let pending: number[] = [];
        let pendingPage = 1252;
        let pendingFormat: CharFormat | null = null;
        let pendingLink: DocumentLink | undefined;
        const top = () => stack[stack.length - 1];
        const linkOf = (): DocumentLink | undefined => {
            for (let i = stack.length - 1; i >= 0; i--) if (stack[i].rtfField?.link) return stack[i].rtfField!.link;
            return undefined;
        };
        const pageOf = (g: Group) => fonts.get(g.char.font)?.codePage ?? codePage;
        /** Text in a symbol font: its codes as the characters they draw. */
        const symbolic = (g: Group) => g.dest === 'body' && fonts.get(g.char.font)?.symbol === true;
        const symbols = (s: string, g: Group) => symbolText(s, fonts.get(g.char.font)?.name ?? '');
        const flush = () => {
            if (!pending.length) return;
            const s = decoder(pendingPage).decode(Uint8Array.from(pending));
            pending = [];
            emit(s, true);
        };
        /** Text for the group's destination. */
        const emit = (s: string, decoded = false) => {
            const g = top();
            if (!decoded) flush();
            if (!g) return;
            if (g.dest === 'body') doc.text(!decoded && symbolic(g) ? symbols(s, g) : s, decoded && pendingFormat ? pendingFormat : g.char, decoded ? pendingLink : linkOf());
            else if (g.text) g.text.push(s);
            else if (g.dest === 'fonttbl' && font) font.name.push(s);
            else if (g.dest === 'colortbl' && s.includes(';')) {
                for (const _ of s.matchAll(/;/g)) {
                    colors.push(color ? `rgb(${color[0]}, ${color[1]}, ${color[2]})` : '');
                    color = null;
                }
            }
        };
        const byte = (b: number) => {
            const g = top();
            if (skipChars > 0) {
                skipChars--;
                return;
            }
            if (symbolic(g)) {
                flush();
                return emit(String.fromCharCode(b));
            }
            const page = pageOf(g);
            if (pending.length && page !== pendingPage) flush();
            pendingPage = page;
            pendingFormat = g.char;
            pendingLink = linkOf();
            pending.push(b);
        };
        const endFont = () => {
            if (!font) return;
            const name = font.name.join('').replace(/;\s*$/, '').trim();
            // By its name: charset 2 marks every symbol font, but each one's codes are its own.
            fonts.set(font.id, { name, family: font.family, codePage: font.codePage, symbol: isSymbolFont(name) });
            font = null;
        };

        const open = (at: number) => {
            flush();
            const parent = top();
            const g: Group = parent
                ? { ...parent, at, started: false, star: false, depth: parent.depth + 1, char: { ...parent.char }, text: parent.text }
                : { at, dest: 'body', name: null, char: plainChar(0), uc: 1, started: false, star: false, depth: 0, picture: null, object: null, rtfField: null, text: null };
            // Text gathered for a destination goes on into its groups; a picture's and an object's don't make new ones.
            stack.push(g);
            deepest = Math.max(deepest, g.depth);
        };
        /** The group becomes destination `name`: what it is, and its field. */
        const destination = (g: Group, name: string) => {
            g.name = name;
            /** Whether it's where the text shown is, before it becomes something else. */
            const inBody = g.dest === 'body';
            if (name === 'fonttbl') g.dest = 'fonttbl';
            else if (name === 'colortbl') g.dest = 'colortbl';
            else if (INFO_TEXT.has(name)) {
                g.dest = 'info-text';
                g.text = [];
            } else if (INFO_TIME.has(name)) {
                g.dest = 'info-time';
                time = {};
            } else if (name === 'pict') {
                g.dest = 'pict';
                g.picture = { kind: 'a picture', hex: new Hex(), width: 0, height: 0, ownWidth: 0, ownHeight: 0, scaleX: 100, scaleY: 100, at: g.at };
            } else if (name === 'object') {
                g.dest = 'object';
                g.object = { shown: inBody, at: g.at, kind: 'embedded', className: '', update: false, hex: null, resultShown: false };
                objects.push(g.object);
            } else if (name === 'objclass') {
                g.dest = 'objclass';
                g.text = [];
            } else if (name === 'objdata' && g.object) {
                g.dest = 'objdata';
                g.object.hex = new Hex();
            } else if (name === 'result' && g.object) {
                g.dest = g.object.shown ? 'body' : 'skip';
                g.object.resultShown = true;
            } else if (name === 'field') {
                g.dest = 'field';
                g.rtfField = { instruction: '', symbol: null, done: false, link: undefined, shown: inBody };
                rtfFields.push(g.rtfField);
            } else if (name === 'fldinst') {
                g.dest = 'fldinst';
                g.text = [];
            }
            // What a field shows, where the field itself is shown: a page number in a footer isn't.
            else if (name === 'fldrslt') {
                g.dest = g.rtfField?.shown && !g.rtfField.symbol ? 'body' : 'skip';
                showSymbol(g);
            } else if (name === 'generator') {
                g.dest = 'generator';
                g.text = [];
            } else if (name === 'template') {
                g.dest = 'template';
                g.text = [];
            } else if (name === 'shp' || name === 'shppict') g.dest = g.dest === 'body' || g.dest === 'shape' ? 'shape' : 'skip';
            else if (name === 'shptxt') g.dest = g.dest === 'shape' ? 'body' : 'skip';
            else if (SKIPPED.has(name) || g.star) g.dest = 'skip';
        };
        const close = (at: number) => {
            flush();
            const g = stack.pop()!;
            skipChars = 0;
            const text = () => (g.text ?? []).join('');
            switch (g.name) {
                case 'fonttbl':
                    endFont();
                    break;
                case 'objclass':
                    if (g.object) g.object.className = text().trim();
                    break;
                case 'fldinst':
                    if (g.rtfField) {
                        g.rtfField.instruction = text().trim();
                        const link = /^\s*HYPERLINK\s+(?:\\[a-z]\s+)*"?([^"\s]+)"?/i.exec(g.rtfField.instruction);
                        if (link) g.rtfField.link = { about: link[1] };
                        // SYMBOL 183 \f "Symbol": Word shows that character, in that font, whatever the result says.
                        const symbol = /^\s*SYMBOL\s+(\d+)(?:.*?\\f\s+"?([^"\\]+?)"?(?:\s|$))?/i.exec(g.rtfField.instruction);
                        if (symbol) {
                            const code = Number(symbol[1]) & 0xffff;
                            g.rtfField.symbol = symbolText(String.fromCharCode(code), symbol[2]?.trim() ?? '');
                        }
                    }
                    break;
                case 'generator':
                    generator = text().replace(/;\s*$/, '').trim();
                    break;
                case 'template':
                    template = text().trim();
                    break;
                case 'pict':
                    if (g.picture) {
                        pictures.push(g.picture);
                        const parent = top();
                        // A picture in the text (not one for older readers, nor a shape's other form) is shown there.
                        if (parent && (parent.dest === 'body' || parent.dest === 'shape')) placePicture(g.picture);
                    }
                    break;
                case 'field':
                    showSymbol(g);
                    break;
                case 'object':
                    if (g.object?.shown && !g.object.resultShown) doc.run({ kind: 'object', text: `[an object: ${g.object.className || 'no class given'}]` });
                    break;
                default:
                    if (g.name && INFO_TEXT.has(g.name)) info.set(DESTINATIONS[g.name], text().trim());
                    else if (g.name && INFO_TIME.has(g.name)) {
                        const t = time;
                        if (t.yr)
                            info.set(
                                DESTINATIONS[g.name],
                                `${t.yr}-${String(t.mo ?? 1).padStart(2, '0')}-${String(t.dy ?? 1).padStart(2, '0')} ${String(t.hr ?? 0).padStart(2, '0')}:${String(t.min ?? 0).padStart(2, '0')}`
                            );
                    }
            }
            if (!stack.length) end = at + 1;
        };
        /** A SYMBOL field's character, once, in the field's place. */
        const showSymbol = (g: Group) => {
            const f = g.rtfField;
            if (!f?.symbol || f.done || !f.shown) return;
            f.done = true;
            doc.text(f.symbol, g.char, f.link);
        };
        const drawer = new MetafileDrawer();
        /** A picture in the text: drawn when the readers here can draw it, said in words when they can't. */
        const placePicture = (p: Picture) => {
            const drawn = drawPicture(p, drawer);
            if (!drawn) return doc.run({ kind: 'object', text: `[${/^[AEIOU]/.test(p.kind) ? 'an' : 'a'} ${p.kind} picture]` });
            doc.run({ kind: 'picture', picture: doc.pictures.push(drawn) - 1, place: 'inline' });
        };

        const word = (name: string, param: number | null, at: number) => {
            const g = top();
            if (!g) return;
            const first = !g.started;
            g.started = true;
            if (first && DESTINATIONS[name] !== undefined) return destination(g, name);
            if (first && g.star) return destination(g, name);
            const on = param === null || param !== 0;
            // Inside an object's data, control words other than \bin aren't data: Word skips them.
            if (g.dest === 'objdata' && g.object?.hex) {
                g.object.hex.junk++;
                return;
            }
            switch (name) {
                case 'ansicpg':
                    if (param) codePage = param;
                    return;
                case 'mac':
                    codePage = 10000;
                    return;
                case 'pc':
                    codePage = 437;
                    return;
                case 'pca':
                    codePage = 850;
                    return;
                case 'deff':
                    defaultFont = param ?? 0;
                    return;
                case 'uc':
                    g.uc = Math.max(0, Math.min(param ?? 1, 10));
                    return;
                case 'u':
                    if (param === null) return;
                    emit(String.fromCharCode(param < 0 ? param + 65536 : param));
                    skipChars = g.uc;
                    return;
                case 'objupdate':
                    if (g.object) g.object.update = true;
                    return;
                case 'objemb':
                case 'objlink':
                case 'objautlink':
                case 'objsub':
                case 'objpub':
                case 'objicemb':
                case 'objhtml':
                case 'objocx':
                    if (g.object)
                        g.object.kind = {
                            objemb: 'embedded',
                            objlink: 'linked',
                            objautlink: 'linked, updated by itself',
                            objsub: 'subscribed',
                            objpub: 'published',
                            objicemb: 'embedded (Mac)',
                            objhtml: 'HTML control',
                            objocx: 'ActiveX control',
                        }[name]!;
                    return;
            }
            if (g.dest === 'fonttbl') {
                if (name === 'f') {
                    endFont();
                    font = { id: param ?? 0, name: [], codePage };
                } else if (font && FAMILIES[name]) font.family = FAMILIES[name];
                else if (font && name === 'fcharset') {
                    // 0 is ANSI_CHARSET, Western (1252) whatever the document's code page; 1 is the default, the document's.
                    font.codePage = param === 0 ? 1252 : param === 1 ? codePage : (CHARSETS[param ?? 0] ?? (param === 2 ? 1252 : codePage));
                }
                return;
            }
            if (g.dest === 'colortbl') {
                color ??= [0, 0, 0];
                if (name === 'red') color[0] = param ?? 0;
                else if (name === 'green') color[1] = param ?? 0;
                else if (name === 'blue') color[2] = param ?? 0;
                return;
            }
            if (g.dest === 'info-time') {
                if (['yr', 'mo', 'dy', 'hr', 'min', 'sec'].includes(name)) time[name] = param ?? 0;
                return;
            }
            if (g.dest === 'pict' && g.picture) {
                const p = g.picture;
                const kinds: Record<string, string> = {
                    pngblip: 'PNG',
                    jpegblip: 'JPEG',
                    emfblip: 'EMF',
                    wmetafile: 'WMF',
                    dibitmap: 'DIB',
                    wbitmap: 'bitmap',
                    macpict: 'Mac PICT',
                    pmmetafile: 'OS/2 metafile',
                    wbmbitspixel: '',
                };
                if (kinds[name]) p.kind = kinds[name];
                else if (name === 'picwgoal') p.width = (param ?? 0) / 20;
                else if (name === 'pichgoal') p.height = (param ?? 0) / 20;
                else if (name === 'picw') p.ownWidth = param ?? 0;
                else if (name === 'pich') p.ownHeight = param ?? 0;
                else if (name === 'picscalex') p.scaleX = param ?? 100;
                else if (name === 'picscaley') p.scaleY = param ?? 100;
                return;
            }
            if (g.dest !== 'body') return;
            const c = g.char;
            switch (name) {
                case 'plain':
                    g.char = plainChar(defaultFont);
                    return;
                case 'pard':
                    para = plainPara();
                    return;
                case 'f':
                    flush();
                    c.font = param ?? 0;
                    return;
                case 'fs':
                    c.size = param ?? 24;
                    return;
                case 'b':
                    c.bold = on;
                    return;
                case 'i':
                    c.italic = on;
                    return;
                case 'ul':
                    c.underline = on ? 'single' : null;
                    return;
                case 'uldb':
                    c.underline = 'double';
                    return;
                case 'uld':
                    c.underline = 'dotted';
                    return;
                case 'ulnone':
                    c.underline = null;
                    return;
                case 'strike':
                    c.strike = on;
                    return;
                case 'v':
                    c.hidden = on;
                    return;
                case 'cf':
                    c.color = param ?? 0;
                    return;
                case 'ql':
                case 'qj':
                    para.align = 'left';
                    return;
                case 'qc':
                    para.align = 'center';
                    return;
                case 'qr':
                    para.align = 'right';
                    return;
                case 'li':
                    para.left = param ?? 0;
                    return;
                case 'ri':
                    para.right = param ?? 0;
                    return;
                case 'fi':
                    para.first = param ?? 0;
                    return;
                case 'sb':
                    para.before = param ?? 0;
                    return;
                case 'sa':
                    para.after = param ?? 0;
                    return;
                case 'intbl':
                    para.inTable = true;
                    return;
                case 'trowd':
                    doc.cellEdges = [];
                    return;
                case 'cellx':
                    doc.cellEdges.push(param ?? 0);
                    return;
                case 'par':
                case 'sect':
                case 'page':
                    flush();
                    doc.endParagraph(para);
                    return;
                case 'line':
                    flush();
                    doc.run({ kind: 'break' });
                    return;
                case 'tab':
                    flush();
                    doc.run({ kind: 'tab' });
                    return;
                case 'cell':
                case 'nestcell':
                    flush();
                    doc.endCell(para);
                    return;
                case 'row':
                case 'nestrow':
                    flush();
                    doc.endRow();
                    return;
            }
            if (SYMBOLS[name]) emit(SYMBOLS[name]);
            void at;
        };

        // The tokens, one pass, the groups on a stack of their own: nesting can go deeper than any call stack.
        let p = 0;
        const n = data.length;
        while (p < n) {
            const c = data[p];
            if (end >= 0) break;
            if (c === 0x7b) {
                open(p);
                p++;
                continue;
            }
            if (c === 0x7d) {
                if (stack.length) close(p);
                p++;
                continue;
            }
            const g = top();
            if (!g) {
                // Before the first brace: nothing a reader reads.
                p++;
                continue;
            }
            if (c === 0x5c) {
                const next = data[p + 1];
                if (next === undefined) break;
                const isLetter = (b: number) => (b >= 0x61 && b <= 0x7a) || (b >= 0x41 && b <= 0x5a);
                if (isLetter(next)) {
                    let q = p + 1;
                    while (q < n && q - p <= 32 && isLetter(data[q])) q++;
                    const name = String.fromCharCode(...data.subarray(p + 1, q));
                    let param: number | null = null;
                    let r = q;
                    if (data[r] === 0x2d || (data[r] >= 0x30 && data[r] <= 0x39)) {
                        const neg = data[r] === 0x2d;
                        if (neg) r++;
                        let v = 0;
                        const digits = r;
                        while (r < n && data[r] >= 0x30 && data[r] <= 0x39 && r - digits < 10) v = v * 10 + (data[r++] - 0x30);
                        param = neg ? -v : v;
                    }
                    if (data[r] === 0x20) r++;
                    if (name === 'bin') {
                        // Raw bytes, as many as it says: in a picture's or an object's data, they're data.
                        const length = Math.max(0, Math.min(param ?? 0, n - r));
                        const bytes = data.subarray(r, r + length);
                        if (g.dest === 'objdata' && g.object?.hex) g.object.hex.bin(bytes);
                        else if (g.dest === 'pict' && g.picture) g.picture.hex.bin(bytes);
                        p = r + length;
                        continue;
                    }
                    if (g.dest === 'body' || g.dest === 'fonttbl' || g.text) {
                        if (name !== 'u' && !SYMBOLS[name]) flush();
                    }
                    word(name, param, p);
                    p = r;
                    continue;
                }
                // Control symbols.
                if (next === 0x27) {
                    const h = String.fromCharCode(data[p + 2] ?? 0, data[p + 3] ?? 0);
                    const v = /^[0-9a-f]{2}$/i.test(h) ? parseInt(h, 16) : 0x3f;
                    g.started = true;
                    if (g.dest === 'objdata' && g.object?.hex) g.object.hex.junk++;
                    else byte(v);
                    p += 4;
                    continue;
                }
                if (next === 0x2a) {
                    g.star = true;
                    p += 2;
                    continue;
                }
                g.started = true;
                if (g.dest === 'objdata' && g.object?.hex) g.object.hex.junk++;
                else if (skipChars > 0) skipChars--;
                else if (next === 0x7b || next === 0x7d || next === 0x5c) emit(String.fromCharCode(next));
                else if (next === 0x7e) emit(' ');
                else if (next === 0x5f) emit('‑');
                else if (next === 0x0d || next === 0x0a) {
                    flush();
                    if (g.dest === 'body') doc.endParagraph(para);
                } else if (next === 0x09) {
                    flush();
                    if (g.dest === 'body') doc.run({ kind: 'tab' });
                }
                p += 2;
                continue;
            }
            // Text, to the next brace or backslash.
            let q = p;
            while (q < n && data[q] !== 0x7b && data[q] !== 0x7d && data[q] !== 0x5c) q++;
            g.started = true;
            if (g.dest === 'objdata' && g.object?.hex) g.object.hex.text(data, p, q);
            else if (g.dest === 'pict' && g.picture) g.picture.hex.text(data, p, q);
            else if (g.dest !== 'skip' && g.dest !== 'object' && g.dest !== 'field' && g.dest !== 'shape') {
                for (let i = p; i < q; i++) {
                    const b = data[i];
                    if (b === 0x0d || b === 0x0a) continue;
                    if (skipChars > 0) {
                        skipChars--;
                        continue;
                    }
                    if (b === 0x09) {
                        flush();
                        if (g.dest === 'body') doc.run({ kind: 'tab' });
                        continue;
                    }
                    if (b >= 0x80) byte(b);
                    else {
                        // A run of plain ASCII at once.
                        let k = i;
                        while (k < q && data[k] < 0x80 && data[k] !== 0x0d && data[k] !== 0x0a && data[k] !== 0x09) k++;
                        emit(String.fromCharCode(...data.subarray(i, Math.min(k, i + 65536))));
                        i = k - 1;
                    }
                }
            }
            p = q;
        }
        flush();
        if (stack.length) {
            warnings.push(
                `${stack.length === 1 ? 'One of its groups isn’t' : `${stack.length.toLocaleString('en-US')} of its groups aren’t`} closed before the file ends: it may have been cut short. Word reads it anyway.`
            );
            while (stack.length) close(n - 1);
            end = n;
        }
        if (end < 0) end = n;
        const rootEnd = end;
        // What follows the last brace: Word ignores it. Line ends and zeros after it are how writers end the file.
        const after = data.subarray(end);
        if (after.every((b) => b === 0x0d || b === 0x0a || b === 0 || b === 0x20)) end = n;

        // Pictures, under Contents.
        const entries: Entry[] = [];
        const extensions: Record<string, string> = { PNG: 'png', JPEG: 'jpg', EMF: 'emf', WMF: 'wmf', DIB: 'bmp', bitmap: 'bin', 'Mac PICT': 'pict' };
        pictures.forEach((pic, i) => {
            const bytes: Uint8Array = pic.kind === 'DIB' ? dibToBmp(pic.hex.out.bytes) : pic.hex.out.bytes.slice();
            const ext = extensions[pic.kind] ?? 'bin';
            entries.push({ name: `picture ${i + 1}.${ext}`, label: `picture ${i + 1}.${ext}`, offset: pic.at, size: bytes.length, data: bytes });
        });

        // Objects: their data, its native data, a packaged file; and what they'd do.
        const objectRows: TableRow[] = [];
        objects.forEach((o, i) => {
            const n1 = i + 1;
            const name = `Object ${n1}${o.className ? ` (“${o.className}”)` : ''}`;
            const raw = o.hex?.out.bytes.slice() ?? new Uint8Array(0);
            if (o.hex?.junk)
                warnings.push(
                    `${name}’s data has ${o.hex.junk === 1 ? 'something' : `${o.hex.junk.toLocaleString('en-US')} things`} mixed into its hex that aren’t hex digits (control words, other characters), which Word skips: a way to hide an object from what scans for one.`
                );
            if (o.hex?.odd) warnings.push(`${name}’s data has an odd number of hex digits: Word drops the last one.`);
            if (o.update) warnings.push(`${name} is set to update itself when the document opens (\\objupdate), with no click: exploit documents use it to start an object at once.`);
            const ole = readOle1(raw);
            let detail = '';
            if (!raw.length) detail = 'no data';
            else if (!ole) {
                detail = 'data that isn’t an OLE 1.0 object';
                entries.push({ name: `object ${n1}.bin`, label: `object ${n1}`, offset: o.at, size: raw.length, data: raw });
            } else {
                for (const w of ole.problems) warnings.push(`${name}: ${w}`);
                if (ole.className && o.className && ole.className.toLowerCase() !== o.className.toLowerCase())
                    warnings.push(`${name} says in the text it’s “${o.className}”, but its data says “${ole.className}”: Word goes by its data.`);
                const cls = ole.className || o.className;
                const clsid = ole.native ? compoundClass(ole.native) : null;
                const real = clsid ? CLASS_IDS[clsid] : undefined;
                if (real && cls && !cls.toLowerCase().startsWith(real.toLowerCase()))
                    warnings.push(`${name} says it’s “${cls}”, but what it holds is a compound file for ${real} (class ID ${clsid}): Word starts ${real}.`);
                const kind = real ?? cls;
                if (/^Equation\.3$/i.test(kind))
                    warnings.push(
                        `${name} is an Equation Editor 3.0 equation, which Word starts when it shows it: the editor had flaws (CVE-2017-11882, CVE-2018-0802) that exploit documents use to run code, and Microsoft took it out of Office in 2018.`
                    );
                if (/^OLE2Link$/i.test(kind) || ole.format === 'linked') {
                    const url = (ole.native && linkedUrl(ole.native)) || ole.link;
                    warnings.push(
                        `${name} is a link${url ? ` to ${url}` : ''}, which Word follows to fetch and show what it links to${o.update ? ', at once' : ''}: CVE-2017-0199 used such a link to run a script (an HTA file) from a web server.`
                    );
                }
                detail = `${ole.format}, ${bytesLabel(ole.native?.length ?? 0)}`;
                if (ole.native?.length) {
                    entries.push({ name: `object ${n1} (${cls || 'no class'}).bin`, label: `object ${n1} (${cls || 'no class'})`, offset: o.at, size: ole.native.length, data: ole.native.slice() });
                    if (/^Package$/i.test(kind)) {
                        const pkg = readPackage(ole.native);
                        if (pkg) {
                            detail = `a packaged file, “${pkg.label}”, ${bytesLabel(pkg.data.length)}`;
                            entries.push({ name: pkg.label || `object ${n1} package`, label: `object ${n1}: ${pkg.label}`, offset: o.at, size: pkg.data.length, data: pkg.data.slice() });
                            if (RUNS.test(pkg.label) || RUNS.test(pkg.path))
                                warnings.push(
                                    `${name} is a packaged file, “${pkg.label}” (from ${pkg.path || 'no path'}), which Windows runs when its icon in the document is opened: it’s under Contents.`
                                );
                        }
                    }
                }
            }
            objectRows.push({ group: 'Objects', cells: { n: String(n1), class: o.className || '(none)', kind: o.kind, data: detail, update: o.update ? 'yes' : 'no' } });
        });

        // Fields: links shown, and what Word does with the rest.
        const fieldRows: TableRow[] = [];
        for (const f of rtfFields) {
            if (!f.instruction) continue;
            fieldRows.push({ group: 'Fields', cells: { instruction: f.instruction.length > 300 ? `${f.instruction.slice(0, 300)}…` : f.instruction } });
            const words = f.instruction.trim().split(/\s+/);
            const kind = words[0]?.toUpperCase();
            if (kind === 'DDE' || kind === 'DDEAUTO')
                warnings.push(
                    `A field asks another program for data (${kind}: “${f.instruction.slice(0, 120)}”): Word starts the program it names${kind === 'DDEAUTO' ? ' when the document opens, after asking' : ' when the field is updated'}, and documents used it in 2017 to run commands.`
                );
            const remote = /(?:https?:\/\/|\\\\|\/\/)[^\s"]+/i.exec(f.instruction);
            if (remote && ['INCLUDEPICTURE', 'INCLUDETEXT', 'LINK', 'IMPORT'].includes(kind ?? ''))
                warnings.push(`A field fetches ${remote[0]} (${kind}) when it’s updated: it tells that server the document was opened, and a \\\\server path sends it the reader’s Windows sign-in.`);
        }
        if (template && /^(https?:|\\\\|\/\/)/i.test(template))
            warnings.push(`Its attached template is ${template}, which Word fetches when the document opens: a way to bring in macros from elsewhere (template injection).`);

        // The text, drawn: pictures decoded by the readers for them.
        const blocks = doc.finish(para);
        const summary: [string, string][] = [];
        for (const key of ['Title', 'Subject', 'Author', 'Company', 'Created', 'Last saved', 'Last saved by']) if (info.get(key)) summary.push([key, info.get(key)!]);
        if (generator) summary.push(['Written by', generator]);
        summary.push(['Text', `${doc.characters.toLocaleString('en-US')} characters, ${doc.paragraphs.toLocaleString('en-US')} paragraphs`]);
        if (pictures.length) summary.push(['Pictures', `${pictures.length.toLocaleString('en-US')} (${[...new Set(pictures.map((x) => x.kind))].join(', ')})`]);
        if (objects.length) summary.push(['Objects', objects.map((o) => o.className || '(no class)').join(', ')]);
        const links = rtfFields.filter((f) => f.link).length;
        if (links) summary.push(['Links', links.toLocaleString('en-US')]);
        if (template) summary.push(['Template', template]);
        summary.push(['Code page', String(codePage)]);
        if (deepest > 100) summary.push(['Groups nested', `${deepest.toLocaleString('en-US')} deep`]);

        const items: { title: string; preview: Preview }[] = [];
        items.push({
            title: 'Document',
            preview: {
                kind: 'document',
                title: info.get('Title') || 'Document',
                pages: [{ title: info.get('Title') || 'Document', fixed: [], body: blocks }],
                start: 0,
                styles: doc.styles,
                pictures: doc.pictures,
                note: 'Its text, paragraphs, tables and character formatting, as near as a browser draws them; page layout, headers, footers and shapes aren’t drawn.',
            },
        });
        if (objectRows.length)
            items.push({
                title: 'Objects',
                preview: {
                    kind: 'table',
                    columns: [
                        { key: 'n', label: '#', numeric: true },
                        { key: 'class', label: 'Class' },
                        { key: 'kind', label: 'Kind' },
                        { key: 'data', label: 'Data' },
                        { key: 'update', label: 'Updates by itself' },
                    ],
                    groups: ['Objects'],
                    rows: objectRows,
                },
            });
        if (fieldRows.length) items.push({ title: 'Fields', preview: { kind: 'table', columns: [{ key: 'instruction', label: 'Instruction' }], groups: ['Fields'], rows: fieldRows } });

        // The structure: every group and token, in a second pass, now the fonts and colors are known.
        const shape = outline(data, rootEnd, { fonts, colors, codePage, isDestination: (w) => DESTINATIONS[w] !== undefined, groupName: (w) => WORDS[w]?.label ?? DESTINATIONS[w] ?? `\\${w}` });
        shape.root.value = `${doc.characters.toLocaleString('en-US')} characters`;
        shape.root.note = 'The whole document is one group: “{\\rtf1”, the header’s control words, the tables, then the text.';
        const fields: Field[] = [shape.root];
        if (end < n && rootEnd < n) fields.push(field('After the document', rootEnd, n - rootEnd, bytesLabel(n - rootEnd), 'After its last brace: Word ignores it.'));
        if (shape.html) items.splice(1, 0, { title: 'HTML (as Outlook kept it)', preview: { kind: 'text', text: shape.html } });
        return {
            title: objects.length ? 'RTF document, with objects' : 'RTF document',
            summary,
            fields,
            entries,
            end,
            warnings,
            preview: items.length === 1 ? items[0].preview : { kind: 'stack', items },
        } satisfies Parsed;
    },
};

/** The size a picture is shown at, in screen pixels: as the document says, or its metafile's own. */
function shownSize(p: Picture): { width: number; height: number } | undefined {
    const own = /^[WE]MF$/.test(p.kind) ? 96 / 2540 : 0;
    const size = (goal: number, units: number, scale: number) => ((goal > 0 ? (goal * 96) / 72 : units * own) * scale) / 100;
    const [width, height] = [size(p.width, p.ownWidth, p.scaleX), size(p.height, p.ownHeight, p.scaleY)];
    // Past Word's largest page (22 inches), or under a pixel, it's a mistake.
    return [width, height].every((v) => v >= 1 && v <= 2112) ? { width: Math.round(width), height: Math.round(height) } : undefined;
}

/** A picture drawn by the reader for its kind (PNG, JPEG, a bitmap, a metafile), or null when there's none here, it can't be read, or there's no room for more. */
function drawPicture(p: Picture, drawer: MetafileDrawer): DocumentPicture | null {
    const { kind } = p;
    const { bytes } = p.hex.out;
    if (!bytes.length) return null;
    const about = `${/^[AEIOU]/.test(kind) ? 'an' : 'a'} ${kind} picture`;
    const shown = shownSize(p);
    if (/^[WE]MF$/.test(kind)) {
        const drawing = drawer.draw(bytes.slice());
        return drawing && { ...(shown ?? { width: drawing.width, height: drawing.height }), drawing, about, hotspots: [] };
    }
    const reader = kind === 'PNG' ? png : kind === 'JPEG' ? jpeg : kind === 'DIB' ? bmp : null;
    if (!reader || !drawer.open) return null;
    try {
        const r = reader.parse(kind === 'DIB' ? dibToBmp(bytes) : bytes.slice(), { name: 'picture', names: [] });
        const drawn = r.preview?.kind === 'stack' ? r.preview.items.find((i) => i.preview.kind === 'picture')?.preview : r.preview;
        if (drawn?.kind === 'picture' && drawer.spend(drawn.width * drawn.height)) return { width: drawn.width, height: drawn.height, rgba: drawn.rgba, shown, about, hotspots: [] };
    } catch {
        // Said in words instead.
    }
    return null;
}

export default parser;
