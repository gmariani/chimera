import type { Entry, Field } from '../../core/types';
import type { Fields, Table } from './table';

/** What one font's tables tell the others while they're read: counts, formats, names. */
export interface Font {
    budget: Fields;
    warnings: string[];
    entries: Entry[];
    /** maxp's numGlyphs. */
    glyphCount: number;
    unitsPerEm: number;
    /** head's indexToLocFormat: 0 for 16-bit loca offsets (halved), 1 for 32-bit. */
    indexToLocFormat: number;
    /** hhea's numberOfHMetrics, vhea's numOfLongVerMetrics. */
    hMetrics: number;
    vMetrics: number;
    ascender: number;
    descender: number;
    /** The name table's strings by name ID, the Windows ones first. */
    names: Map<number, string>;
    /** Each glyph's name, from post or the CFF charset. */
    glyphNames: string[];
    /** The first character each glyph shows, from cmap. */
    characters: Map<number, number>;
    /** Every character the cmap maps, and its glyph. */
    mapped: number;
    /** loca's offsets into glyf, one more than the glyphs. */
    loca: number[] | null;
}

export interface TableReading {
    /** The table in a few words, for its field's value. */
    value?: string;
    fields: Field[];
}

export type TableReader = (t: Table, font: Font) => TableReading;

/** A glyph by its number and, when it has one, its name: `Glyph 36 “A”`. */
export const glyphLabel = (font: Font, g: number) => {
    const name = font.glyphNames[g];
    return name ? `Glyph ${g.toLocaleString('en-US')} “${name}”` : `Glyph ${g.toLocaleString('en-US')}`;
};
