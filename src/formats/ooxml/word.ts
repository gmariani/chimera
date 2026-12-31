import { bytesLabel } from '../../core/bytes';
import { n, plural } from '../../core/field-reader';
import type { DocumentBlock, DocumentLink, DocumentParagraph, DocumentPicture, DocumentPreview, DocumentRun, DocumentStyle, DocumentTable, DrawingPreview, Preview, TableRow } from '../../core/types';
import { child, descendants, elements, textIn, type XmlNode } from '../../core/xml';
import { MetafileDrawer } from '../metafile/inside';
import { isSymbolFont, symbolText } from '../metafile/symbols';
import { decodePicture, unpackedMetafile } from '../pictures';
import { Counter, Lists, numberText } from './numbering';
import { BoundData } from './bound-data';
import { dateText, type Package, type Relationship } from './package';
import { type CellPlace, type CharProps, hasLines, isDark, on, over, type ParaProps, points, shading, Styles, tableLook, type TableLook } from './styles';

/**
 * A Word document's text (WordprocessingML): word/document.xml has the body, paragraphs (w:p) of runs (w:r) and tables
 * (w:tbl); its relationships lead to the styles, the lists' definitions, the notes, the headers and footers, the
 * comments and the pictures. Fields keep the instruction Word follows and the last result it gave, which is what's
 * shown. With changes tracked, what was taken out is still in the file: it's shown apart, and the text is as it would be
 * with the changes accepted.
 *
 * ECMA-376, "Office Open XML File Formats", part 1 (sections 17 to 22), and part 3 for the alternatives newer programs
 * write (mc:AlternateContent). Checked against LibreOffice's text of the same documents.
 */

/** Paragraphs laid out; past them a browser struggles, and the rest is counted. */
const MOST_PARAGRAPHS = 20_000;
/** Tables in tables, and text boxes in text boxes. */
const MOST_NESTED = 20;
const MOST_ROWS = 2_000;
/** Characters shown of one tracked change. */
const MOST_CHANGED = 5_000;
const MOST_COLUMNS = 200;
/** Tables and cells laid out: a table needs no text to be long. */
const MOST_CELLS = 50_000;
/** Elements looked at for the text left in controls tied to data: controls inside controls would look at the same ones again. */
const MOST_LOOKED_AT = 2_000_000;

export interface WordView {
    summary: [string, string][];
    items: { title: string; preview: Preview }[];
    warnings: string[];
    alerts: string[];
}

interface FieldState {
    instruction: string;
    /** Its result has started. */
    result: boolean;
    /** What its result says, for a field it's part of. */
    text: string;
    link?: DocumentLink;
    /** A form's checkbox or list, and what it shows. */
    form?: string;
}

interface EmbeddedObject {
    program: string;
    linked: boolean;
    target?: Relationship;
}

interface Change {
    kind: string;
    who: string;
    when: string;
    text: string;
}

/** What text is in: its part, its lists' numbers, what it's on, and how deep in boxes and tables. */
interface Place {
    part: string;
    counter: Counter;
    fields: FieldState[];
    depth: number;
    table?: { look: TableLook; place: CellPlace; fill: string | null };
    /** What the part says about the spaces at its texts' ends, for texts that don't say (xml:space). */
    space?: string;
    /** In a note: the number it shows for itself. */
    mark?: string;
}

/** What's worked out for a paragraph before its runs are read. */
interface Around {
    place: Place;
    styles: CharProps[];
    fill: string | null;
    runs: DocumentRun[];
    link?: DocumentLink;
    /** In a tracked insertion. */
    added?: boolean;
    /** Text boxes in it, shown after it. */
    boxes: DocumentBlock[];
}

/** Newer kinds of content that are read here; anything else that has an alternative is shown as that. */
const KNOWN = /^(wps|wpg|wpc|w14|w15|wp14|a14)$/;
const REMOTE = /(?:https?|ftp|mhtml):\/*[^\s"]+|\\\\[^\s"]+/i;

class WordReader {
    readonly styles: DocumentStyle[] = [];
    readonly pictures: DocumentPicture[] = [];
    readonly objects: EmbeddedObject[] = [];
    readonly controls: string[] = [];
    readonly instructions = new Map<string, number>();
    readonly changes: Change[] = [];
    readonly merged: { target: string; at?: number }[] = [];
    /** Footnotes and endnotes, by their IDs, with the number each shows, in the order the text refers to them. */
    readonly notes = { footnote: new Map<string, string>(), endnote: new Map<string, string>() };
    private readonly numbered = { footnote: 0, endnote: 0 };
    /** Content controls that show something else than the text left in them. */
    readonly bound: { said: string; shown: string }[] = [];
    hidden = '';
    private readonly data: BoundData;
    links = 0;
    paragraphs = 0;
    characters = 0;
    skipped = 0;
    private cells = 0;
    private lookedAt = 0;
    undrawn = 0;
    /** Tables and text boxes past the most that are laid out inside one another. */
    tooDeep = 0;
    private readonly styleIndex = new Map<string, number>();
    private readonly look: Styles;
    readonly lists: Lists;
    private readonly drawer = new MetafileDrawer();
    private readonly decoded = new Map<string, { width: number; height: number; rgba?: Uint8Array; drawing?: DrawingPreview } | null>();

    constructor(
        private readonly pkg: Package,
        readonly main: string
    ) {
        this.data = new BoundData(pkg, main);
        const part = (type: string) => pkg.xml(pkg.related1(main, type)?.name ?? '');
        this.look = new Styles(part('styles'), part('theme'));
        this.lists = new Lists(part('numbering'), (style) => this.look.listOf(style));
    }

    start(part: string): Place {
        return { part, counter: new Counter(this.lists), fields: [], depth: 0, space: this.pkg.xml(part)?.attributes['xml:space'] };
    }

    private style(p: CharProps, fill: string | null): number {
        const back = p.back ?? null;
        const style: DocumentStyle = {
            ...(p.font ? { face: p.font } : {}),
            size: p.size ?? 10,
            ...(p.bold ? { bold: true } : {}),
            ...(p.italic ? { italic: true } : {}),
            ...(p.underline ? { underline: p.underline } : {}),
            ...(p.strike ? { strike: true } : {}),
            ...(p.raise ? { raise: p.raise } : {}),
            ...(back ? { back } : {}),
            ...(p.color ? { color: p.color } : isDark(back ?? fill) ? { color: '#ffffff' } : {}),
        };
        const key = JSON.stringify(style);
        let i = this.styleIndex.get(key);
        if (i === undefined) this.styleIndex.set(key, (i = this.styles.push(style) - 1));
        return i;
    }

    private add(s: string, p: CharProps, a: Around) {
        if (!s) return;
        const { fields } = a.place;
        const open = fields[fields.length - 1];
        // Text in a field's instruction isn't shown; in the result of a field that's in another's instruction, it's part of that.
        if (open) {
            if (!open.result) {
                open.instruction += s;
                return;
            }
            if (open.text.length < 10_000) open.text += s;
            if (fields.some((f) => !f.result)) return;
        }
        if (p.hidden) {
            if (this.hidden.length < 100_000) this.hidden += s;
            return;
        }
        const text = p.caps ? s.toUpperCase() : s;
        this.characters += text.length;
        const link = a.link ?? fields.findLast((f) => f.link)?.link;
        const style = this.style(p, a.fill);
        const last = a.runs[a.runs.length - 1];
        if (last?.kind === 'text' && last.style === style && last.link === link) last.text += text;
        else a.runs.push({ kind: 'text', text, style, ...(link ? { link } : {}) });
    }

    /** Something other than text, when it's in what's shown. */
    private put(run: DocumentRun, p: CharProps, a: Around) {
        if (p.hidden || a.place.fields.some((f) => !f.result)) return;
        a.runs.push(run);
    }

    private linkTo(place: Place, id: string | undefined, anchor: string | undefined): DocumentLink {
        const r = this.pkg.relationship(place.part, id);
        this.links++;
        return { about: [r?.target, anchor].filter(Boolean).join('#').slice(0, 2_000) || 'It doesn’t say where it leads.' };
    }

    private alternative(e: XmlNode): XmlNode | undefined {
        const inside = elements(e);
        return inside.find((x) => x.name === 'mc:Choice' && (x.attributes.Requires ?? '').split(/\s+/).every((p) => KNOWN.test(p))) ?? inside.find((x) => x.name === 'mc:Fallback');
    }

    private change(kind: string, e: XmlNode) {
        let text = '';
        for (const x of descendants(e)) {
            if (x.name === 'w:t' || x.name === 'w:delText') text += textIn(x);
            else if (x.name === 'w:tab') text += '\t';
            if (text.length > MOST_CHANGED) break;
        }
        if (!text) return;
        const who = e.attributes['w:author'] ?? '';
        const when = e.attributes['w:date'] ?? '';
        const last = this.changes[this.changes.length - 1];
        if (last && last.kind === kind && last.who === who && last.when === when && last.text.length < MOST_CHANGED) last.text += text;
        else if (this.changes.length < MOST_ROWS) this.changes.push({ kind, who, when, text });
    }

    /** What's in a paragraph: runs, and what wraps them. */
    private inline(list: XmlNode, a: Around) {
        for (const e of elements(list)) {
            switch (e.name) {
                case 'w:r':
                    this.run(e, a);
                    break;
                case 'w:hyperlink': {
                    const link = this.linkTo(a.place, e.attributes['r:id'], e.attributes['w:anchor']);
                    this.inline(e, { ...a, link });
                    break;
                }
                case 'w:ins':
                case 'w:moveTo':
                    // One inside another is part of it.
                    if (e.name === 'w:ins' && !a.added) this.change('Added', e);
                    this.inline(e, { ...a, added: true });
                    break;
                case 'w:del':
                    this.change('Taken out', e);
                    break;
                case 'w:sdt':
                    this.inline(this.control(e, 'w:r'), a);
                    break;
                case 'w:smartTag':
                case 'w:customXml':
                case 'w:dir':
                case 'w:bdo':
                    this.inline(e, a);
                    break;
                case 'w:fldSimple': {
                    const field: FieldState = { instruction: '', result: false, text: '' };
                    a.place.fields.push(field);
                    this.add(e.attributes['w:instr'] ?? '', {}, a);
                    this.separate(field, a);
                    this.inline(e, a);
                    this.endField(a);
                    break;
                }
                case 'mc:AlternateContent': {
                    const chosen = this.alternative(e);
                    if (chosen) this.inline(chosen, a);
                    break;
                }
                case 'm:oMath':
                case 'm:oMathPara':
                    this.add(mathText(e, 0), this.look.look(a.styles, {}), a);
                    break;
                case 'w:subDoc':
                    this.put({ kind: 'object', text: '[Another document, kept outside this one]' }, {}, a);
                    break;
            }
        }
    }

    /**
     * A content control's contents. One tied to data kept with the document (w:dataBinding) shows what the data says when
     * Word opens it, whatever text was left in the control: that's what's given here too, in the control's own look.
     */
    private control(e: XmlNode, holds: 'w:r' | 'w:p'): XmlNode {
        const content = child(e, 'w:sdtContent') ?? { name: '', attributes: {}, children: [] };
        const pr = child(e, 'w:sdtPr');
        const binding = child(pr, 'w:dataBinding') ?? child(pr, 'w15:dataBinding');
        if (!binding || !child(pr, 'w:text') || this.lookedAt > MOST_LOOKED_AT) return content;
        const value = this.data.value(binding.attributes['w:storeItemID'] ?? '', binding.attributes['w:xpath'] ?? '');
        let said = '';
        for (const x of descendants(content)) {
            this.lookedAt++;
            if (x.name === 'w:t') said += textIn(x);
        }
        if (!value || value.replace(/\s+/g, '') === said.replace(/\s+/g, '')) return content;
        this.bound.push({ said, shown: value });
        const first = [...descendants(content)].find((x) => x.name === 'w:r');
        const lines = value
            .split(/\r\n?|\n/)
            .flatMap((line, i): XmlNode[] => [...(i ? [{ name: 'w:br', attributes: {}, children: [] }] : []), { name: 'w:t', attributes: { 'xml:space': 'preserve' }, children: [line] }]);
        const run: XmlNode = { name: 'w:r', attributes: {}, children: [...elements(first).filter((x) => x.name === 'w:rPr'), ...lines] };
        if (holds === 'w:r') return { ...content, children: [run] };
        const paragraph = child(content, 'w:p');
        return paragraph ? { ...content, children: [{ ...paragraph, children: [...elements(paragraph).filter((x) => x.name === 'w:pPr'), run] }] } : content;
    }

    private separate(field: FieldState, a: Around) {
        field.result = true;
        const words = field.instruction.trim().match(/"[^"]*"?|\S+/g) ?? [];
        if (words[0]?.toUpperCase() !== 'HYPERLINK') return;
        let [address, anchor] = ['', ''];
        for (let i = 1; i < words.length; i++) {
            if (/^\\l$/i.test(words[i])) anchor = words[++i] ?? '';
            else if (/^\\[ot]$/i.test(words[i])) i++;
            else if (!/^\\/.test(words[i]) && !address) address = words[i];
        }
        const about = [address, anchor]
            .map((s) => s.replace(/"/g, ''))
            .filter(Boolean)
            .join('#');
        if (!a.link) this.links++;
        field.link = { about: about.slice(0, 2_000) || 'It doesn’t say where it leads.' };
    }

    private endField(a: Around) {
        const { fields } = a.place;
        const field = fields.pop();
        if (!field) return;
        const instruction = field.instruction.replace(/\s+/g, ' ').trim();
        if (instruction && (this.instructions.has(instruction) || this.instructions.size < MOST_ROWS)) this.instructions.set(instruction, (this.instructions.get(instruction) ?? 0) + 1);
        // A macro's button has no result: what it says is the rest of its instruction. A double click runs the macro.
        const button = /^MACROBUTTON\s+\S+\s+(.+)$/i.exec(instruction);
        if (button && !field.text) this.add(button[1], this.look.look(a.styles, {}), a);
        // A field in another's instruction gives what it says to it. QUOTE with numbers says the characters they're the codes of.
        const outer = fields[fields.length - 1];
        if (outer && !outer.result) {
            const codes = /^QUOTE((?:\s+\d{1,5})+)$/i.exec(instruction)?.[1].trim().split(/\s+/).map(Number);
            outer.instruction += codes ? String.fromCharCode(...codes.slice(0, 2_000)) : field.text;
        }
    }

    private run(e: XmlNode, a: Around) {
        const rPr = child(e, 'w:rPr');
        const p = this.look.look([...a.styles, this.look.charStyle(child(rPr, 'w:rStyle')?.attributes['w:val'])], this.look.char(rPr));
        this.pieces(e, p, a);
    }

    private pieces(e: XmlNode, p: CharProps, a: Around) {
        const text = (s: string) => this.add(p.font && isSymbolFont(p.font) ? symbolText(s, p.font) : s, p, a);
        for (const c of elements(e)) {
            switch (c.name) {
                case 'w:t': {
                    const said = textIn(c);
                    text((c.attributes['xml:space'] ?? a.place.space) === 'preserve' ? said : said.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, ''));
                    break;
                }
                case 'w:tab':
                case 'w:ptab':
                    this.put({ kind: 'tab' }, p, a);
                    break;
                case 'w:br':
                case 'w:cr':
                    this.put({ kind: 'break' }, p, a);
                    break;
                case 'w:noBreakHyphen':
                    this.add('\u2011', p, a);
                    break;
                case 'w:softHyphen':
                    this.add('\u00ad', p, a);
                    break;
                case 'w:sym': {
                    const code = parseInt(c.attributes['w:char'] ?? '', 16);
                    const font = c.attributes['w:font'] ?? '';
                    if (code > 0 && code < 0x10000) this.add(symbolText(String.fromCharCode(code), font), isSymbolFont(font) ? p : { ...p, font: font.slice(0, 100) || p.font }, a);
                    break;
                }
                case 'w:instrText': {
                    const { fields } = a.place;
                    const open = fields[fields.length - 1];
                    if (open && !open.result && open.instruction.length < 100_000) open.instruction += textIn(c);
                    break;
                }
                case 'w:fldChar': {
                    const kind = c.attributes['w:fldCharType'];
                    const { fields } = a.place;
                    if (kind === 'begin' && fields.length < 100) fields.push({ instruction: '', result: false, text: '', form: formText(child(c, 'w:ffData')) });
                    else if (kind === 'separate' && fields.length) this.separate(fields[fields.length - 1], a);
                    else if (kind === 'end') {
                        const form = fields[fields.length - 1]?.form;
                        this.endField(a);
                        if (form) this.add(form, p, a);
                    }
                    break;
                }
                case 'w:footnoteReference':
                case 'w:endnoteReference': {
                    const kind = c.name === 'w:footnoteReference' ? 'footnote' : 'endnote';
                    const list = this.notes[kind];
                    const own = on(c.attributes['w:customMarkFollows'] === undefined ? undefined : { ...c, attributes: { 'w:val': c.attributes['w:customMarkFollows'] } });
                    const mark = own ? '' : numberText(++this.numbered[kind], this.noteFormat(kind));
                    // Each note is shown once, whatever refers to it again.
                    const id = c.attributes['w:id'] ?? '';
                    if (!list.has(id)) list.set(id, mark);
                    this.add(mark, { ...p, raise: 'up' }, a);
                    break;
                }
                case 'w:footnoteRef':
                case 'w:endnoteRef':
                    this.add(a.place.mark ?? '', { ...p, raise: 'up' }, a);
                    break;
                case 'w:drawing':
                    this.drawing(c, p, a);
                    break;
                case 'w:pict':
                case 'w:object':
                    this.legacy(c, p, a);
                    break;
                case 'w:ruby':
                    // What the small text beside a character says, after it in brackets.
                    for (const part of ['w:rubyBase', 'w:rt']) {
                        const inside = child(c, part);
                        if (!inside) continue;
                        if (part === 'w:rt') this.add('(', p, a);
                        this.inline(inside, a);
                        if (part === 'w:rt') this.add(')', p, a);
                    }
                    break;
                case 'mc:AlternateContent': {
                    const chosen = this.alternative(c);
                    if (chosen) this.pieces(chosen, p, a);
                    break;
                }
            }
        }
    }

    private noteFormat(kind: 'footnote' | 'endnote'): string {
        const settings = this.pkg.xml(this.pkg.related1(this.main, 'settings')?.name ?? '');
        return child(settings, `w:${kind}Pr`, 'w:numFmt')?.attributes['w:val'] ?? (kind === 'footnote' ? 'decimal' : 'lowerRoman');
    }

    /** A picture, chart, diagram or shape as Word 2007 and later keep it (DrawingML). */
    private drawing(e: XmlNode, p: CharProps, a: Around) {
        const frame = elements(e)[0];
        const extent = child(frame, 'wp:extent')?.attributes;
        const [width, height] = [Number(extent?.cx) / 9525, Number(extent?.cy) / 9525];
        const data = child(frame, 'a:graphic', 'a:graphicData');
        this.shapes(data, p, a, [width, height]);
    }

    /** What's in a drawing, at any depth: its pictures and its text. */
    private shapes(data: XmlNode | undefined, p: CharProps, a: Around, size: [number, number]) {
        const pictures: XmlNode[] = [];
        const walk = (list: XmlNode | undefined, depth: number) => {
            for (const c of elements(list)) {
                if (c.name === 'pic:pic') pictures.push(c);
                else if (c.name === 'w:txbxContent') this.box(c, p, a);
                else if (c.name === 'c:chart') {
                    const title = this.wordsIn(a.place.part, c.attributes['r:id'], ['c:chart', 'c:title'], '');
                    this.put({ kind: 'object', text: `[A chart${title ? `: ${title.slice(0, 200)}` : ''}]` }, p, a);
                } else if (c.name === 'dgm:relIds') {
                    const said = this.wordsIn(a.place.part, c.attributes['r:dm'], [], ', ');
                    this.put({ kind: 'object', text: `[A diagram${said ? `: ${said.slice(0, 1_000)}` : ''}]` }, p, a);
                } else if (c.name === 'mc:AlternateContent') walk(this.alternative(c), depth + 1);
                else if (depth < 50) walk(c, depth + 1);
            }
        };
        walk(data, 0);
        for (const pic of pictures) {
            const blip = child(pic, 'pic:blipFill', 'a:blip')?.attributes ?? {};
            // Alone, it's shown at the size it's given in the text; in a group, at its own.
            const own = child(pic, 'pic:spPr', 'a:xfrm', 'a:ext')?.attributes;
            this.picture(blip['r:embed'] || blip['r:link'], pictures.length === 1 ? size : [Number(own?.cx) / 9525, Number(own?.cy) / 9525], p, a);
        }
    }

    /** What a chart or a diagram says, or the part of it at `inside`: worked out once, however often it's shown. */
    private wordsIn(from: string, id: string | undefined, inside: string[], between: string): string {
        const part = this.pkg.relationship(from, id)?.part;
        if (!part) return '';
        let said = this.saidIn.get(part.name);
        if (said === undefined) {
            const words: string[] = [];
            for (const t of descendants(child(this.pkg.xml(part.name), ...inside))) if (t.name === 'a:t' && words.length < 200) words.push(textIn(t));
            this.saidIn.set(part.name, (said = words.join(between)));
        }
        return said;
    }
    private readonly saidIn = new Map<string, string>();

    /** What Word 97 to 2003 drew (VML), and embedded objects with the picture they show. */
    private legacy(e: XmlNode, p: CharProps, a: Around) {
        const walk = (list: XmlNode, size: [number, number], depth: number) => {
            for (const c of elements(list)) {
                const style = c.attributes.style ?? '';
                const dimension = (name: string) => (points(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([\\d.]{1,12}(?:pt|in|cm|mm|pc))`, 'i').exec(style)?.[1]) ?? NaN) * (96 / 72);
                const own: [number, number] = style ? [dimension('width'), dimension('height')] : size;
                if (c.name === 'v:imagedata') this.picture(c.attributes['r:id'] ?? c.attributes['r:pict'], size, p, a);
                else if (c.name === 'v:textpath' && c.attributes.string) this.put({ kind: 'object', text: c.attributes.string.slice(0, 1_000) }, p, a);
                else if (c.name === 'w:txbxContent') this.box(c, p, a);
                else if (c.name === 'o:OLEObject') {
                    const target = this.pkg.relationship(a.place.part, c.attributes['r:id']);
                    if (this.objects.length < MOST_ROWS) this.objects.push({ program: (c.attributes.ProgID ?? '').slice(0, 100), linked: c.attributes.Type === 'Link', target });
                } else if (c.name === 'w:control') {
                    if (this.controls.length < MOST_ROWS) this.controls.push((c.attributes['w:name'] ?? '').slice(0, 100));
                } else if (c.name === 'mc:AlternateContent') {
                    const chosen = this.alternative(c);
                    if (chosen) walk(chosen, size, depth + 1);
                } else if (depth < 50) walk(c, own, depth + 1);
            }
        };
        walk(e, [NaN, NaN], 0);
    }

    private box(e: XmlNode, p: CharProps, a: Around) {
        if (p.hidden) return;
        if (a.place.depth >= MOST_NESTED) {
            this.tooDeep++;
            return;
        }
        for (const b of this.blocks(e, { ...a.place, fields: [], depth: a.place.depth + 1, table: undefined })) a.boxes.push(b);
    }

    private picture(id: string | undefined, [width, height]: [number, number], p: CharProps, a: Around) {
        const r = this.pkg.relationship(a.place.part, id);
        if (!r) return;
        // Past Word's largest page (22 inches), or under a pixel, it's a mistake.
        const shown = [width, height].every((v) => v >= 1 && v <= 2_112) ? { width: Math.round(width), height: Math.round(height) } : undefined;
        if (!r.part) {
            this.put({ kind: 'object', text: r.external ? `[A picture kept elsewhere: ${r.target.slice(0, 300)}]` : '[A picture that isn’t in the file]' }, p, a);
            return;
        }
        let drawn = this.decoded.get(r.part.name);
        if (drawn === undefined) {
            const data = unpackedMetafile(r.part.data);
            const drawing = this.drawer.draw(data);
            drawn = drawing ? { width: drawing.width, height: drawing.height, drawing } : decodePicture(data, this.drawer);
            this.decoded.set(r.part.name, drawn);
        }
        const about = r.part.name.slice(r.part.name.lastIndexOf('/') + 1);
        if (!drawn) this.undrawn++;
        const size = shown ?? { width: drawn?.width ?? 120, height: drawn?.height ?? 40 };
        const picture: DocumentPicture = drawn?.rgba
            ? { ...drawn, ...(shown ? { shown } : {}), about, hotspots: [] }
            : { ...(drawn?.drawing ? { drawing: drawn.drawing } : {}), ...size, about, hotspots: [] };
        this.put({ kind: 'picture', picture: this.pictures.push(picture) - 1, place: 'inline', ...(a.link ? { link: a.link } : {}) }, p, a);
    }

    private paragraph(e: XmlNode, place: Place): DocumentBlock[] {
        if (++this.paragraphs > MOST_PARAGRAPHS) {
            this.skipped++;
            return [];
        }
        const pPr = child(e, 'w:pPr');
        const own = this.look.para(pPr);
        const id = child(pPr, 'w:pStyle')?.attributes['w:val'] ?? this.look.defaultOf('paragraph');
        const fromStyle = this.look.paraStyle(id);
        const list = own.list ?? fromStyle.list;
        // How deep: as the paragraph says, or its style, or the level that goes with its style (or one that's based on).
        const at =
            own.level ??
            fromStyle.level ??
            (list
                ? this.look
                      .chain(id)
                      .map((s) => this.lists.levelOfStyle(list, s.id))
                      .findLast((x) => x >= 0)
                : undefined) ??
            0;
        // An empty paragraph that only ends a section isn't numbered, as Word's own tables of contents show.
        const bare = !!child(pPr, 'w:sectPr') && !elements(e).some((x) => x.name === 'w:r');
        const item = list && list !== '0' && !bare ? place.counter.next(list, at) : null;
        const fromList = this.look.para(item?.level.pPr);
        // A list the paragraph is put in moves it, over its style; one its style is in doesn't, where the style says.
        const p: ParaProps =
            own.list === undefined ? over(this.look.basePara, place.table?.look.para, fromList, fromStyle, own) : over(this.look.basePara, place.table?.look.para, fromStyle, fromList, own);
        const fill = p.background ?? place.table?.fill ?? null;
        const styles = [...(place.table ? [place.table.look.char(place.table.place)] : []), this.look.charStyle(id)];
        const a: Around = { place, styles, fill, runs: [], boxes: [] };
        if (item) {
            const mark = this.look.look(styles, over(this.look.char(child(pPr, 'w:rPr')), this.look.char(item.level.rPr)));
            const label = mark.font && isSymbolFont(mark.font) ? symbolText(item.label, mark.font) : item.label.replace(/[\uf000-\uf0ff]/g, '•');
            if (label && !mark.hidden) {
                a.runs.push({ kind: 'text', text: label, style: this.style({ ...mark, underline: null }, fill) });
                if (item.level.after === 'tab') a.runs.push({ kind: 'tab' });
                else if (item.level.after === 'space') this.add(' ', mark, a);
            }
        }
        this.inline(e, a);
        const out: DocumentParagraph = { kind: 'paragraph', runs: a.runs, align: p.align ?? 'left' };
        if (p.rtl && p.align !== 'center') out.align = p.align === 'right' ? 'left' : 'right';
        if (p.left) out.indentLeft = p.left;
        if (p.right) out.indentRight = p.right;
        if (p.first) out.indentFirst = p.first;
        if (p.before) out.spaceBefore = p.before;
        if (p.after) out.spaceAfter = p.after;
        if (p.line) out.lineSpacing = p.line;
        if (p.tabs?.length) out.tabs = p.tabs;
        if (p.border) out.border = p.border;
        if (p.background) out.background = p.background;
        if (p.together) this.together.set(out, id ?? '');
        return a.boxes.length ? [...(a.runs.length ? [out] : []), ...a.boxes] : [out];
    }
    /** Paragraphs that leave no space between themselves and others of their style. */
    private readonly together = new WeakMap<DocumentBlock, string>();

    /** Paragraphs and tables, and what wraps them. */
    blocks(list: XmlNode | undefined, place: Place): DocumentBlock[] {
        const out: DocumentBlock[] = [];
        const add = (blocks: DocumentBlock[]) => {
            for (const b of blocks) out.push(b);
        };
        const walk = (from: XmlNode | undefined, depth: number) => {
            for (const e of elements(from)) {
                if (e.name === 'w:p') add(this.paragraph(e, place));
                else if (e.name === 'w:tbl') {
                    if (place.depth >= MOST_NESTED) this.tooDeep++;
                    else if (++this.cells > MOST_CELLS) this.skipped++;
                    else out.push(this.table(e, place));
                } else if (e.name === 'w:sdt') walk(this.control(e, 'w:p'), depth + 1);
                else if (e.name === 'mc:AlternateContent') walk(this.alternative(e), depth + 1);
                else if (/^w:(customXml|ins|moveTo|smartTag)$/.test(e.name) && depth < 100) walk(e, depth + 1);
                else if (e.name === 'w:altChunk') {
                    const r = this.pkg.relationship(place.part, e.attributes['r:id']);
                    this.merged.push({ target: r?.part?.name ?? r?.target ?? 'a part that isn’t there' });
                    out.push({ kind: 'paragraph', runs: [{ kind: 'object', text: `[Another document, merged in here: ${r?.part?.name ?? r?.target ?? 'it isn’t in the file'}]` }] });
                } else if (/^m:oMath(Para)?$/.test(e.name)) {
                    add(this.paragraph({ name: 'w:p', attributes: {}, children: [e] }, place));
                }
            }
        };
        walk(list, 0);
        for (let i = 1; i < out.length; i++) {
            const [before, after] = [out[i - 1], out[i]];
            const style = this.together.get(after);
            if (style === undefined || this.together.get(before) !== style || before.kind !== 'paragraph' || after.kind !== 'paragraph') continue;
            delete before.spaceAfter;
            delete after.spaceBefore;
        }
        return out;
    }

    private table(e: XmlNode, place: Place): DocumentTable {
        const tblPr = child(e, 'w:tblPr');
        const look = tableLook(this.look, tblPr);
        const grid = elements(child(e, 'w:tblGrid'))
            .filter((c) => c.name === 'w:gridCol')
            .slice(0, MOST_COLUMNS)
            .map((c) => Math.max(1, points(c.attributes['w:w']) ?? 72));
        const rows: XmlNode[] = [];
        const collect = (list: XmlNode | undefined, name: string, to: XmlNode[], depth = 0) => {
            for (const x of elements(list)) {
                if (x.name === name) to.push(x);
                else if (x.name === 'w:sdt') collect(child(x, 'w:sdtContent'), name, to, depth + 1);
                else if (/^w:(customXml|ins|moveTo)$/.test(x.name) && depth < 100) collect(x, name, to, depth + 1);
            }
        };
        collect(e, 'w:tr', rows);
        const out: DocumentTable = { kind: 'table', columns: [], relative: false, rows: [], spans: [], fills: [] };
        let lines = look.lines;
        /** The cell above, by column, for cells merged down into it. */
        let above = new Map<number, [number, number]>();
        const kept = rows.filter((tr) => {
            if (!child(tr, 'w:trPr', 'w:del')) return true;
            this.change('Table row taken out', { ...tr, attributes: child(tr, 'w:trPr', 'w:del')?.attributes ?? {} });
            return false;
        });
        for (const [r, tr] of kept.entries()) {
            if (this.paragraphs > MOST_PARAGRAPHS || this.cells > MOST_CELLS) {
                this.skipped += kept.length - r;
                break;
            }
            const cells: XmlNode[] = [];
            collect(tr, 'w:tc', cells);
            const row: DocumentBlock[][] = [];
            const spans: [number, number][] = [];
            const fills: (string | undefined)[] = [];
            const below = new Map<number, [number, number]>();
            const span = (s: string | undefined) => Math.min(MOST_COLUMNS, Math.max(1, Math.floor(Number(s)) || 1));
            const before = Number(child(tr, 'w:trPr', 'w:gridBefore')?.attributes['w:val']) || 0;
            let column = 0;
            if (before > 0) {
                column = span(String(before));
                row.push([]);
                spans.push([column, 1]);
                fills.push(undefined);
            }
            for (const [c, tc] of cells.entries()) {
                this.cells++;
                const tcPr = child(tc, 'w:tcPr');
                const across = span(child(tcPr, 'w:gridSpan')?.attributes['w:val']);
                const merge = child(tcPr, 'w:vMerge');
                const top = above.get(column);
                if (merge && merge.attributes['w:val'] !== 'restart' && top) {
                    top[1]++;
                    below.set(column, top);
                    column += across;
                    continue;
                }
                const at: CellPlace = { firstRow: r === 0, lastRow: r === kept.length - 1, firstColumn: c === 0, lastColumn: c === cells.length - 1, row: r };
                const fill = shading(child(tcPr, 'w:shd')) ?? look.fill(at) ?? null;
                lines ||= hasLines(child(tcPr, 'w:tcBorders'));
                row.push(this.blocks(tc, { ...place, depth: place.depth + 1, table: { look, place: at, fill } }));
                const covers: [number, number] = [across, 1];
                spans.push(covers);
                fills.push(fill ?? undefined);
                if (merge) below.set(column, covers);
                column += across;
                if (row.length >= MOST_COLUMNS) break;
            }
            above = below;
            while (grid.length < Math.min(column, MOST_COLUMNS)) grid.push(72);
            out.rows.push(row);
            out.spans!.push(spans);
            out.fills!.push(fills);
        }
        // Without lines, what keeps one column's text from the next is the cells' margins.
        out.columns = grid.map((width, i) => (lines || !i ? { width, gap: 0 } : { width: Math.max(1, width - 10.8), gap: 10.8 }));
        if (lines) out.lines = true;
        if (!out.fills!.some((f) => f.some(Boolean))) delete out.fills;
        return out;
    }

    heading(text: string): DocumentParagraph {
        return { kind: 'paragraph', runs: [{ kind: 'text', text, style: this.style({ font: 'Arial', size: 9, bold: true, color: '#666666' }, null) }], align: 'left', spaceBefore: 12, spaceAfter: 4 };
    }

    document(title: string, body: DocumentBlock[], note?: string): DocumentPreview {
        return { kind: 'document', title, pages: [{ title, fixed: [], body }], start: 0, styles: this.styles, pictures: this.pictures, ...(note ? { note } : {}) };
    }
}

/** What a form's checkbox or list shows. */
function formText(data: XmlNode | undefined): string | undefined {
    const box = child(data, 'w:checkBox');
    if (box) return on(child(box, 'w:checked') ?? child(box, 'w:default')) ? '☒' : '☐';
    const list = child(data, 'w:ddList');
    if (!list) return undefined;
    const entries = elements(list).filter((e) => e.name === 'w:listEntry');
    return entries[Number(child(list, 'w:result')?.attributes['w:val'] ?? child(list, 'w:default')?.attributes['w:val']) || 0]?.attributes['w:val'];
}

/** An equation on one line: (a)/(b), x^2, √(y). */
function mathText(e: XmlNode, depth: number): string {
    if (depth > 100) return '';
    const part = (name: string) => {
        const inside = child(e, name);
        return inside ? mathText(inside, depth + 1) : '';
    };
    const grouped = (s: string) => (s.length > 1 ? `(${s})` : s);
    const mark = (pr: string, name: string, or: string) => {
        const c = child(e, pr, name);
        return c ? (c.attributes['m:val'] ?? '') : or;
    };
    switch (e.name) {
        case 'm:t':
        case 'w:t':
            return textIn(e);
        case 'm:f':
            return `${grouped(part('m:num'))}/${grouped(part('m:den'))}`;
        case 'm:sSup':
            return `${part('m:e')}^${grouped(part('m:sup'))}`;
        case 'm:sSub':
            return `${part('m:e')}_${grouped(part('m:sub'))}`;
        case 'm:sSubSup':
            return `${part('m:e')}_${grouped(part('m:sub'))}^${grouped(part('m:sup'))}`;
        case 'm:rad': {
            const degree = part('m:deg');
            return `${degree ? `${degree}` : ''}√${grouped(part('m:e'))}`;
        }
        case 'm:nary': {
            const [sub, sup] = [part('m:sub'), part('m:sup')];
            return `${mark('m:naryPr', 'm:chr', '∫')}${sub ? `_${grouped(sub)}` : ''}${sup ? `^${grouped(sup)}` : ''}${part('m:e')}`;
        }
        case 'm:d':
            return `${mark('m:dPr', 'm:begChr', '(')}${elements(e)
                .filter((c) => c.name === 'm:e')
                .map((c) => mathText(c, depth + 1))
                .join(mark('m:dPr', 'm:sepChr', '|'))}${mark('m:dPr', 'm:endChr', ')')}`;
        default:
            return elements(e)
                .map((c) => mathText(c, depth + 1))
                .join('');
    }
}

const PROTECTION: Record<string, string> = {
    readOnly: 'It can be read, not changed',
    comments: 'Only comments can be added',
    trackedChanges: 'Every change is tracked',
    forms: 'Only its forms can be filled in',
};

export function readWord(pkg: Package, main: string, title = 'Document'): WordView {
    const root = pkg.xml(main);
    const reader = new WordReader(pkg, main);
    const bodies = elements(root).filter((e) => e.name === 'w:body');
    const body: XmlNode | undefined = bodies.length > 1 ? { ...bodies[0], children: bodies.flatMap((b) => b.children) } : bodies[0];
    const [warnings, alerts]: string[][] = [[], []];
    if (!body) warnings.push(`${main} has no text (w:body): Word wouldn’t open it.`);
    if (bodies.length > 1) warnings.push(`${main} has ${n(bodies.length)} bodies of text, where a document has one. Programs differ on which they show: all of it is shown here.`);
    const blocks = reader.blocks(body, reader.start(main));
    const counted = { paragraphs: reader.paragraphs, characters: reader.characters };

    const notes = (['footnote', 'endnote'] as const).map((kind) => {
        const part = pkg.related1(main, `${kind}s`);
        const list = elements(part && pkg.xml(part.name)).filter((e) => e.name === `w:${kind}` && !/^(separator|continuation)/.test(e.attributes['w:type'] ?? ''));
        // In the order the text has them; then any the text doesn't refer to.
        const wanted = [...reader.notes[kind]];
        const unused = list.filter((e) => !reader.notes[kind].has(e.attributes['w:id'] ?? ''));
        const byId = new Map(list.map((e) => [e.attributes['w:id'] ?? '', e]));
        const out: DocumentBlock[] = [];
        for (const [id, mark] of wanted) for (const b of reader.blocks(byId.get(id), { ...reader.start(part?.name ?? ''), mark })) out.push(b);
        if (unused.length) {
            out.push(reader.heading(`Not referred to in the text`));
            for (const e of unused) for (const b of reader.blocks(e, reader.start(part?.name ?? ''))) out.push(b);
        }
        return { kind, count: list.length, blocks: out };
    });
    for (const note of notes) {
        if (!note.blocks.length) continue;
        blocks.push(reader.heading(note.kind === 'footnote' ? 'Footnotes' : 'Endnotes'));
        for (const b of note.blocks) blocks.push(b);
    }
    // Headers and footers: each part once, though many sections can use it.
    const bands: DocumentBlock[] = [];
    const seen = new Set<string>();
    for (const e of descendants(body)) {
        if (e.name !== 'w:headerReference' && e.name !== 'w:footerReference') continue;
        const part = pkg.relationship(main, e.attributes['r:id'])?.part;
        if (!part || seen.has(part.name)) continue;
        seen.add(part.name);
        const before = reader.characters;
        const pictures = reader.pictures.length;
        const inside = reader.blocks(pkg.xml(part.name) ?? undefined, reader.start(part.name));
        if (reader.characters === before && reader.pictures.length === pictures) continue;
        const where = { first: ', on a first page', even: ', on even pages' }[e.attributes['w:type'] ?? ''] ?? '';
        bands.push(reader.heading(`${e.name === 'w:headerReference' ? 'Header' : 'Footer'}${where}`));
        for (const b of inside) bands.push(b);
    }

    const rows: TableRow[] = [];
    const comments = elements(pkg.xml(pkg.related1(main, 'comments')?.name ?? '')).filter((e) => e.name === 'w:comment');
    for (const e of comments.slice(0, MOST_ROWS)) {
        const text = [...descendants(e)]
            .filter((x) => x.name === 'w:p')
            .map((x) =>
                [...descendants(x)]
                    .filter((t) => t.name === 'w:t')
                    .map(textIn)
                    .join('')
            );
        rows.push({ group: 'Comments', cells: { kind: 'Comment', who: e.attributes['w:author'] ?? '', when: dateText(e.attributes['w:date'] ?? ''), text: text.join('\n').slice(0, 5_000) } });
    }
    for (const c of reader.changes) rows.push({ group: 'Tracked changes', cells: { kind: c.kind, who: c.who, when: dateText(c.when), text: c.text.slice(0, MOST_CHANGED) } });

    const summary: [string, string][] = [['Text', `${n(counted.characters)} characters, ${plural(counted.paragraphs, 'paragraph')}`]];
    for (const note of notes) if (note.count) summary.push([note.kind === 'footnote' ? 'Footnotes' : 'Endnotes', n(note.count)]);
    if (reader.pictures.length) summary.push(['Pictures', n(reader.pictures.length)]);
    if (reader.links) summary.push(['Links', n(reader.links)]);
    if (comments.length) summary.push(['Comments by readers', n(comments.length)]);
    if (reader.changes.length) summary.push(['Tracked changes', `${plural(reader.changes.length, 'change')}: what was taken out is still in the file`]);
    if (reader.hidden.trim()) summary.push(['Hidden text', `${plural(reader.hidden.length, 'character')}, marked so Word doesn’t show ${reader.hidden.length === 1 ? 'it' : 'them'}`]);
    if (reader.bound.length) summary.push(['Filled in from its data', `${plural(reader.bound.length, 'place')}, where Word shows data kept elsewhere in the file, not the text left there`]);
    const settings = pkg.xml(pkg.related1(main, 'settings')?.name ?? '');
    const protection = child(settings, 'w:documentProtection')?.attributes;
    if (protection && /^(1|true|on)$/.test(protection['w:enforcement'] ?? ''))
        summary.push(['Protected', `${PROTECTION[protection['w:edit'] ?? ''] ?? 'Its formatting can’t be changed'}. Only Word holds to that: nothing is encrypted`]);
    if (reader.objects.length) {
        const kinds = new Map<string, number>();
        for (const o of reader.objects) kinds.set(o.program || '(no program)', (kinds.get(o.program || '(no program)') ?? 0) + 1);
        const list = [...kinds].slice(0, 8).map(([k, c]) => (c > 1 ? `${k} × ${n(c)}` : k));
        summary.push(['Embedded objects', `${n(reader.objects.length)} (${list.join(', ')}${kinds.size > 8 ? '…' : ''})`]);
    }

    // What Word does with it, that the person looking at the text wouldn't see.
    for (const [kind, what] of [
        [
            /^Equation\.3$/i,
            'an Equation Editor 3.0 equation, which Word started when it was opened: the editor had flaws (CVE-2017-11882, CVE-2018-0802) that exploit documents use to run code, and Microsoft took it out of Office in 2018',
        ],
        [/^Package$/i, 'a file of any kind, put in the document as an icon: Windows opens it, or runs it, when the icon is opened. Open it under Contents to see what it is'],
    ] as const) {
        const list = reader.objects.filter((o) => kind.test(o.program));
        if (list.length)
            warnings.push(
                `${list.length === 1 ? 'An embedded object' : `${n(list.length)} embedded objects`} (${list
                    .slice(0, 3)
                    .map((o) => o.target?.part?.name ?? o.target?.target ?? 'not in the file')
                    .join(', ')}) ${list.length === 1 ? 'is' : 'are each'} ${what}.`
            );
    }
    if (reader.controls.length)
        warnings.push(
            `It has ${plural(reader.controls.length, 'ActiveX control')}${reader.controls.some(Boolean) ? ` (${reader.controls.filter(Boolean).slice(0, 5).join(', ')})` : ''}: small programs Word starts when it shows them, after asking.`
        );
    for (const { target } of reader.merged.slice(0, 5)) {
        const data = pkg.part(target)?.data;
        warnings.push(
            `It merges in another document (${target}${data ? `, ${bytesLabel(data.length)}` : ''}) when Word opens it. Its text isn’t shown here: open it under Contents. Documents made to attack use this to keep what does the harm out of sight.`
        );
    }
    for (const instruction of reader.instructions.keys()) {
        const kind = /^\S+/.exec(instruction)?.[0].toUpperCase() ?? '';
        const remote = REMOTE.exec(instruction)?.[0];
        if (kind === 'DDE' || kind === 'DDEAUTO')
            alerts.push(
                `A field asks another program for data (“${instruction.slice(0, 200)}”): Word starts the program it names${kind === 'DDEAUTO' ? ' when the document opens, after asking' : ' when the field is updated'}, and documents used it in 2017 to run commands.`
            );
        else if (remote && /^(INCLUDEPICTURE|INCLUDETEXT|LINK|IMPORT)$/.test(kind))
            warnings.push(
                `A field fetches ${remote.slice(0, 300)} (${kind}) when it’s updated: it tells that server the document was opened, and a \\\\server path sends it the reader’s Windows sign-in.`
            );
        if (warnings.length + alerts.length > 200) break;
    }

    const items: WordView['items'] = [
        {
            title: 'Document',
            preview: reader.document(
                title,
                blocks,
                `Its text, tables, lists and pictures, as near as a browser draws them; pages, columns and shapes aren’t laid out, and text boxes come after the paragraph they’re attached to.${reader.changes.length ? ' Tracked changes are shown as if they’d been accepted.' : ''}${reader.skipped ? ` It’s long: only its start is shown, up to ${n(MOST_PARAGRAPHS)} paragraphs and ${n(MOST_CELLS)} table cells.` : ''}${reader.tooDeep ? ` Tables and text boxes more than ${MOST_NESTED} deep in others aren’t shown.` : ''}${reader.undrawn ? ' Pictures in a kind not read here are shown as their names.' : ''}`
            ),
        },
    ];
    if (bands.length) items.push({ title: 'Headers and footers', preview: reader.document('Headers and footers', bands) });
    if (rows.length)
        items.push({
            title: 'Comments and changes',
            preview: {
                kind: 'table',
                columns: [
                    { key: 'kind', label: 'What' },
                    { key: 'who', label: 'Who' },
                    { key: 'when', label: 'When' },
                    { key: 'text', label: 'Text' },
                ],
                groups: [...new Set(rows.map((r) => r.group))],
                rows,
            },
        });
    if (reader.hidden.trim()) items.push({ title: 'Hidden text', preview: { kind: 'text', text: reader.hidden } });
    if (reader.bound.length)
        items.push({
            title: 'Filled in from its data',
            preview: {
                kind: 'table',
                columns: [
                    { key: 'shown', label: 'What Word shows' },
                    { key: 'said', label: 'The text left there' },
                ],
                groups: ['Content controls'],
                rows: reader.bound.slice(0, MOST_ROWS).map((x) => ({ group: 'Content controls', cells: { shown: x.shown.slice(0, 2_000), said: x.said.slice(0, 2_000) } })),
            },
        });
    if (reader.instructions.size)
        items.push({
            title: 'Fields',
            preview: {
                kind: 'table',
                columns: [
                    { key: 'instruction', label: 'Instruction' },
                    { key: 'times', label: 'Times', numeric: true },
                ],
                groups: ['Fields'],
                rows: [...reader.instructions].map(([instruction, times]) => ({
                    group: 'Fields',
                    cells: { instruction: instruction.length > 300 ? `${instruction.slice(0, 300)}…` : instruction, times: n(times) },
                })),
            },
        });
    return { summary, items, warnings, alerts };
}
