import { field } from '../../core/bytes';
import type { Field, FormatParser, TableRow } from '../../core/types';

/**
 * Dune 2000's character map (FONT.BIN, in its DATA\BIN, made by Intelligent Games): for each of the 256 Windows-1252
 * characters, the code of the character its fonts (FONT.FNT, FONTCOL.FNT) draw for it. The fonts keep only the letters
 * the game's languages need, so the accented ones are packed into codes of their own (é is 0x8D, É 0xA3); those the fonts
 * lack, and the control characters, are drawn as the space (0x20).
 *
 * As ModdingWiki's "Dune 2000 Font" describes it (https://moddingwiki.shikadi.net/wiki/Dune_2000_Font).
 */

const cp1252 = new TextDecoder('windows-1252');
const hex = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;
/** The character as text, or a word for those that don't show. */
const shown = (c: number) => (c < 0x20 ? 'a control character' : c === 0x20 ? 'the space' : c === 0x7f ? 'delete' : c === 0xa0 ? 'no-break space' : `“${cp1252.decode(Uint8Array.of(c))}”`);

const parser: FormatParser = {
    parse(data) {
        if (data.length !== 256) throw new Error(`This isn’t Dune 2000’s character map: it’s ${data.length.toLocaleString('en-US')} bytes, not 256.`);
        const warnings: string[] = [];
        const below = [...data].filter((v) => v < 0x20).length;
        if (below) warnings.push(`${below} ${below === 1 ? 'character is' : 'characters are'} given a code below the space (0x20), where the font has nothing: the font’s first character is 0x21.`);

        const fields: Field[] = [];
        const rows: TableRow[] = [];
        let blank = 0;
        let moved = 0;
        for (let c = 0; c < 256; c++) {
            const code = data[c];
            const same = code === c;
            if (code === 0x20 && c !== 0x20) blank++;
            else if (!same) moved++;
            const value = code === 0x20 ? (c === 0x20 ? 'the space' : 'the space: the font has no character for it') : same ? `${hex(code)}, its own` : `font code ${hex(code)}`;
            fields.push(
                field(
                    `${hex(c)} ${shown(c)}`,
                    c,
                    1,
                    value,
                    code === 0x20 && c !== 0x20
                        ? 'The fonts have no letter for this character, so a space is left where it should be.'
                        : same
                          ? 'The fonts keep this character’s letter at its own code.'
                          : 'The fonts keep only the letters the game needs, packed together: this character’s is at another code.',
                    undefined,
                    hex(code)
                )
            );
            const group = c < 0x20 ? 'Control characters' : c < 0x80 ? 'ASCII' : 'Accented and others';
            rows.push({ group, cells: { character: shown(c), code: hex(c), font: code === 0x20 && c !== 0x20 ? 'not drawn (the space)' : hex(code) } });
        }
        return {
            title: 'Character map (Dune 2000)',
            summary: [
                ['Characters', `${(256 - blank).toLocaleString('en-US')} drawn, ${blank.toLocaleString('en-US')} as the space`],
                ['Moved', `${moved.toLocaleString('en-US')} drawn with a font code other than their own`],
            ],
            fields,
            preview: {
                kind: 'table',
                columns: [
                    { key: 'character', label: 'Character' },
                    { key: 'code', label: 'Windows-1252' },
                    { key: 'font', label: 'Font code' },
                ],
                groups: ['ASCII', 'Accented and others', 'Control characters'],
                rows,
            },
            warnings,
        };
    },
};

export default parser;
