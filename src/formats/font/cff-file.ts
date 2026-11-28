import { bytesLabel, fillGaps } from '../../core/bytes';
import type { FormatParser } from '../../core/types';
import { readCff } from './cff';
import { glyphSheet } from './sheet';
import { cffProblem } from './sniff';

/**
 * CFF fonts on their own (Adobe Technical Note 5176, with the Type 2 charstrings of 5177): a PostScript font in the
 * Compact Font Format, with no OpenType around it. That's what a PDF embeds as /FontFile3 with /Subtype /Type1C (a
 * Type 1 font, compacted) or /CIDFontType0C (a CID-keyed one, as CJK fonts are), and what .cff files hold. The same
 * structure as an OpenType font's CFF table, read by the same code; the metrics an OpenType font keeps in its own
 * tables come from the Top DICT here (FontBBox, FontMatrix).
 */

const parser: FormatParser = {
    parse(data) {
        const problem = cffProblem(data);
        if (problem) throw new Error(`This isn’t a CFF font: ${problem}.`);
        const cff = readCff(data, 0);
        const warnings = [...cff.problems];
        const get = (op: string) => cff.top.find((e) => e.op === op)?.operands;
        if (!get('CharStrings')) warnings.push('Its Top DICT doesn’t say where its glyphs are (no CharStrings): it has nothing to draw.');
        const [, bottom = -200, , top = 800] = get('FontBBox') ?? [];
        const [ascender, descender] = top > bottom ? [top, bottom] : [800, -200];
        const matrix = get('FontMatrix');
        const unitsPerEm = matrix && matrix[0] > 0 ? Math.round(1 / matrix[0]) : 1000;
        const ros = get('ROS');
        const items = cff.glyphCount ? [glyphSheet((g) => cff.glyph(g), cff.glyphCount, ascender, descender, warnings)] : [];
        let end = Math.max(0, ...cff.fields.map((f) => f.offset + f.length));
        const fields = fillGaps(data, cff.fields, 0, end, 'Not pointed to');
        // Distiller counts the end of the line into a PDF's font stream (the Generals World Builder manual's fonts end
        // in a CR): taken out of the PDF, the font has one or two bytes of it after its end.
        const tail = data.subarray(end);
        if (tail.length && tail.length <= 2 && tail.every((b) => b === 13 || b === 10)) {
            fields.push({ name: 'End of line', offset: end, length: tail.length, note: 'Not part of the font: the end of the line in the PDF stream it was taken from.' });
            end = data.length;
        }
        const said = (key: string) => cff.strings.get(key) ?? '';
        return {
            title: `Font (CFF${ros ? ', CID-keyed' : ''})`,
            summary: [
                ['Name', cff.name],
                ['Full name', said('FullName')],
                ['Family', said('FamilyName')],
                ['Weight', said('Weight')],
                ['Kind', ros ? `CID-keyed: ${cff.string(ros[0])}-${cff.string(ros[1])}, supplement ${ros[2]}` : 'Name-keyed, as a Type 1 font is'],
                ['Glyphs', cff.glyphCount.toLocaleString('en-US')],
                ['Units per em', String(unitsPerEm)],
                ['Notice', said('Notice') || said('Copyright')],
                ['Size', bytesLabel(data.length)],
            ].filter(([, v]) => v) as [string, string][],
            fields,
            preview: items[0]?.preview,
            end,
            warnings,
        };
    },
};

export default parser;
