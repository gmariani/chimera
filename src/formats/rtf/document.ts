import type { DocumentBlock, DocumentLink, DocumentParagraph, DocumentPicture, DocumentRun, DocumentStyle } from '../../core/types';

/** Character formatting, as RTF's control words set it. */
export interface CharFormat {
    font: number;
    /** In half points. */
    size: number;
    bold: boolean;
    italic: boolean;
    underline: 'single' | 'double' | 'dotted' | null;
    strike: boolean;
    color: number;
    hidden: boolean;
}

export interface ParaFormat {
    align: 'left' | 'right' | 'center';
    /** In twips (a twentieth of a point). */
    left: number;
    right: number;
    first: number;
    before: number;
    after: number;
    inTable: boolean;
}

export const plainChar = (font: number): CharFormat => ({ font, size: 24, bold: false, italic: false, underline: null, strike: false, color: 0, hidden: false });
export const plainPara = (): ParaFormat => ({ align: 'left', left: 0, right: 0, first: 0, before: 0, after: 0, inTable: false });

export interface Font {
    name: string;
    family?: DocumentStyle['family'];
    codePage: number;
    /** The Symbol font: its codes are Greek letters and signs. */
    symbol: boolean;
}

/**
 * The document as it reads: paragraphs of runs in styles, tables of them, pictures and objects in their places. Text
 * comes in a run at a time; paragraphs, cells and rows end as RTF's control words end them.
 */
export class DocumentBuilder {
    readonly blocks: DocumentBlock[] = [];
    readonly styles: DocumentStyle[] = [];
    readonly pictures: DocumentPicture[] = [];
    /** How many characters of text it has. */
    characters = 0;
    paragraphs = 0;
    private readonly styleIndex = new Map<string, number>();
    private runs: DocumentRun[] = [];
    private cell: DocumentParagraph[] = [];
    private row: DocumentParagraph[][] = [];
    private table: { rows: DocumentParagraph[][][]; columns: number[] } | null = null;
    /** The cell boundaries of the row being defined (\cellx), in twips. */
    cellEdges: number[] = [];

    constructor(
        private readonly fonts: Map<number, Font>,
        private readonly colors: string[]
    ) {}

    private style(f: CharFormat): number {
        const font = this.fonts.get(f.font);
        const style: DocumentStyle = {
            ...(font?.name ? { face: font.name } : {}),
            ...(font?.family ? { family: font.family } : {}),
            size: f.size / 2,
            ...(f.bold ? { bold: true } : {}),
            ...(f.italic ? { italic: true } : {}),
            ...(f.underline ? { underline: f.underline } : {}),
            ...(f.strike ? { strike: true } : {}),
            ...(f.color && this.colors[f.color] ? { color: this.colors[f.color] } : {}),
        };
        const key = JSON.stringify(style);
        let i = this.styleIndex.get(key);
        if (i === undefined) {
            i = this.styles.push(style) - 1;
            this.styleIndex.set(key, i);
        }
        return i;
    }

    text(s: string, f: CharFormat, link?: DocumentLink) {
        if (!s || f.hidden) return;
        this.characters += s.length;
        const style = this.style(f);
        const last = this.runs[this.runs.length - 1];
        if (last?.kind === 'text' && last.style === style && last.link === link) last.text += s;
        else this.runs.push({ kind: 'text', text: s, style, ...(link ? { link } : {}) });
    }

    run(r: DocumentRun) {
        this.runs.push(r);
    }

    private paragraph(p: ParaFormat): DocumentParagraph {
        const para: DocumentParagraph = { kind: 'paragraph', runs: this.runs, align: p.align };
        if (p.left) para.indentLeft = p.left / 20;
        if (p.right) para.indentRight = p.right / 20;
        if (p.first) para.indentFirst = p.first / 20;
        if (p.before) para.spaceBefore = p.before / 20;
        if (p.after) para.spaceAfter = p.after / 20;
        this.runs = [];
        this.paragraphs++;
        return para;
    }

    /** \par: the paragraph ends, in a cell when it's in a table. */
    endParagraph(p: ParaFormat) {
        if (p.inTable) this.cell.push(this.paragraph(p));
        else {
            this.endTable();
            this.blocks.push(this.paragraph(p));
        }
    }

    /** \cell: the cell ends, with its last paragraph. */
    endCell(p: ParaFormat) {
        if (this.runs.length || !this.cell.length) this.cell.push(this.paragraph(p));
        this.row.push(this.cell);
        this.cell = [];
    }

    /** \row: the row ends. */
    endRow() {
        if (this.cell.length || this.runs.length) this.endCell(plainPara());
        this.table ??= { rows: [], columns: [] };
        if (this.cellEdges.length > this.table.columns.length) this.table.columns = this.cellEdges.slice();
        this.table.rows.push(this.row);
        this.row = [];
    }

    private endTable() {
        if (!this.table) return;
        const edges = this.table.columns;
        const count = Math.max(edges.length, ...this.table.rows.map((r) => r.length));
        const columns = Array.from({ length: count }, (_, i) => ({ width: Math.max(1, ((edges[i] ?? (edges[i - 1] ?? 0) + 1440) - (edges[i - 1] ?? 0)) / 20), gap: 0 }));
        for (const r of this.table.rows) while (r.length < count) r.push([]);
        this.blocks.push({ kind: 'table', columns, relative: false, rows: this.table.rows });
        this.table = null;
    }

    finish(p: ParaFormat): DocumentBlock[] {
        if (this.cell.length || this.row.length) this.endRow();
        if (this.runs.length) this.blocks.push(this.paragraph({ ...p, inTable: false }));
        this.endTable();
        return this.blocks;
    }
}
