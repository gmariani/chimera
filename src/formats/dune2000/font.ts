import { bytesLabel, field } from '../../core/bytes';
import { FieldReader, plural } from '../../core/field-reader';
import type { FormatParser, IndexedImage, Link } from '../../core/types';
import { D2K_FONT_GLYPHS, d2kFontGlyphs, fplPalette } from './font-sniff';

/**
 * Dune 2000's fonts (FONT.FNT, and FONTCOL.FNT in color), made by Intelligent Games rather than Westwood, in a format
 * of their own: an 8-byte header (a flag always 1, the space's width, the first character's code, the gap between
 * characters, the height), 1,024 bytes of memory addresses left over from saving that mean nothing, then 256
 * characters, each a 32-bit width and height and a byte per pixel. They start at code 0x21 and wrap around past 0xFF;
 * the last, code 0x20, is the space, an empty entry the game ignores for the header's width.
 *
 * The codes aren't Windows-1252's but a compacted version of it: FONT.BIN, in the game's DATA\BIN, maps each
 * Windows-1252 character to the code of the character drawn for it (and those the font lacks to the space). With it
 * among the files in use, each character is named by the letters drawn with it.
 *
 * As ModdingWiki's "Dune 2000 Font" describes it (https://moddingwiki.shikadi.net/wiki/Dune_2000_Font), after Roman
 * "Siberian GRemlin" Lotchenov's research. FONTCOL.FNT's pixels are 0 to 15, colors of FONTCOL.FPL (as OpenD2K found in
 * the game; docs/formats.md, GPL 3, facts only): drawn in them when it's among the files in use, and as shades without.
 */

const cp1252 = new TextDecoder('windows-1252');

/** Shades of white, 0 see-through, so the characters read as text whatever their pixels' values. */
function shades(): Uint8Array {
    const palette = new Uint8Array(768);
    for (let i = 1; i < 256; i++) palette.fill(Math.round(110 + (145 * Math.min(i, 15)) / 15), i * 3, i * 3 + 3);
    return palette;
}

const parser: FormatParser = {
    parse(data, context) {
        const glyphs = d2kFontGlyphs(data);
        if (!glyphs) throw new Error('This isn’t a Dune 2000 font: its header isn’t one, or its 256 characters don’t end where the file does.');
        const [spaceWidth, firstCode, height] = [data[1], data[2], data[4]];
        const warnings: string[] = [];
        if (firstCode !== 0x21)
            warnings.push(`Its first character is code 0x${firstCode.toString(16)}, not 0x21: the game takes them from 0x21, after the space, so it would show every character as the wrong one.`);
        const space = glyphs[255];
        if (space.width * space.height)
            warnings.push(`Its last entry, the space, has a ${space.width} × ${space.height} picture: the game ignores it, and draws the space as ${spaceWidth} pixels of nothing.`);

        // FONT.BIN: which Windows-1252 characters are drawn with each code.
        const links: Link[] = [];
        const drawnWith = new Map<number, string[]>();
        const map = context.find?.('FONT.BIN').find((c) => c.data.length === 256);
        if (context.find) links.push({ name: 'FONT.BIN', role: 'Character codes', source: map?.source });
        if (map)
            for (let c = 0x21; c < 256; c++) {
                const code = map.data[c];
                if (code === 0x20) continue;
                drawnWith.set(code, [...(drawnWith.get(code) ?? []), cp1252.decode(Uint8Array.of(c))]);
            }

        const frames: IndexedImage[] = [];
        const characters = new FieldReader(data, D2K_FONT_GLYPHS);
        glyphs.forEach((g, i) => {
            const code = (firstCode + i) & 0xff;
            const letters = drawnWith.get(code);
            const label = `Code 0x${code.toString(16).padStart(2, '0')}${letters ? ` “${letters.join('”, “')}”` : ''}`;
            const size = g.width * g.height;
            characters.at = g.at;
            characters.group(
                label,
                undefined,
                () => {
                    characters.u32('Width', 'SymbolWidth', { show: (v) => plural(v, 'pixel'), note: 'How wide its picture is, and how far it moves the next letter along.' });
                    characters.u32('Height', 'SymbolHeight', { show: (v) => plural(v, 'pixel'), note: 'How tall its picture is.' });
                    if (size)
                        // Small enough to be drawn as text, each row of it is.
                        characters.group(
                            'Pixels',
                            'SymbolData',
                            () => {
                                for (let y = 0; y < g.height && g.height <= 64 && g.width <= 64; y++) {
                                    const row = data.subarray(characters.at, characters.at + g.width);
                                    characters.push(
                                        field(
                                            `Row ${y}`,
                                            characters.at,
                                            g.width,
                                            Array.from(row, (v) => (v ? '#' : '.')).join(''),
                                            'A byte per pixel, from the left: # one that’s drawn, a dot one that’s see-through (0).'
                                        )
                                    );
                                    characters.at += g.width;
                                }
                                characters.at = g.at + 8 + size;
                                return bytesLabel(size);
                            },
                            'Its picture, row by row from the top, a byte per pixel. 0 is see-through; the rest are colors.'
                        );
                    return i === 255 ? 'The space (ignored)' : `${g.width} × ${g.height}`;
                },
                i === 255
                    ? 'The last character is the space. The game ignores this entry, and uses the header’s width.'
                    : letters
                      ? 'One character’s picture. The letters are those FONT.BIN draws with it.'
                      : 'One character’s picture. Its code is where it is in the font, not the letter’s in any alphabet.'
            );
            if (i < 255 && g.width && g.height) frames.push({ width: g.width, height: g.height, pixels: data.slice(g.at + 8, g.at + 8 + g.width * g.height) });
        });
        const colors = new Set<number>();
        for (const g of glyphs) for (let k = 0; k < g.width * g.height; k++) colors.add(data[g.at + 8 + k]);
        const drawn = glyphs.filter((g, i) => i < 255 && g.width * g.height).length;
        // A colored font (FONTCOL.FNT) is drawn in FONTCOL.FPL's colors, when it's among the files in use.
        const colored = colors.size > 2;
        const fpl = colored ? context.find?.('FONTCOL.FPL').find((c) => c.data.length === 1024) : undefined;
        if (colored && context.find) links.push({ name: 'FONTCOL.FPL', role: 'Its colors', source: fpl?.source });
        const palette = (fpl && fplPalette(fpl.data)) || shades();

        const r = new FieldReader(data, 0);
        r.group(
            'Header',
            undefined,
            () => {
                r.u8('Loaded', 'FontLoadedFlag', { show: (v) => (v ? 'Yes' : 'No'), note: 'Always 1. The file is a copy of what the game keeps in memory, where it means the font is loaded.' });
                r.u8('Space width', 'SpaceWidth', { show: (v) => plural(v, 'pixel'), note: 'How far the space between words moves the next letter along.' });
                r.u8('First character', 'FirstSymbol', { hex: true, note: 'The code of the first character below: 0x21, the one after the space.' });
                r.u8('Gap', 'Padding', { show: (v) => plural(v, 'pixel'), note: 'The space left between two letters.' });
                r.u8('Height', 'FontHeight', { show: (v) => plural(v, 'pixel'), note: 'How tall the font is: a line of text takes this much.' });
                [5, 6, 7].forEach((i) => r.u8('Unused', `Unused0${i}`, { note: 'Always 0.' }));
                return `${height} pixels tall`;
            },
            'What’s true of the font as a whole.'
        );
        r.bytes(
            'Leftover addresses',
            'DataOffsets',
            D2K_FONT_GLYPHS - 8,
            '256 addresses, one for each character’s picture, in the memory of the computer that saved the font. They mean nothing here.'
        );
        return {
            title: 'Font (Dune 2000)',
            summary: [
                ['Characters', `${drawn} drawn, of 255`],
                ['Height', `${height} pixels`],
                ['Space', `${spaceWidth} pixels wide`],
                ['Colors', colors.size <= 2 ? 'one, and see-through' : `${colors.size - 1} shades, and see-through`],
                ...(map ? [['Character codes', `from FONT.BIN: ${drawnWith.size} codes have letters`] as [string, string]] : []),
            ],
            fields: [
                ...r.fields,
                {
                    ...field(
                        'Characters',
                        D2K_FONT_GLYPHS,
                        data.length - D2K_FONT_GLYPHS,
                        `${drawn} drawn`,
                        'Every character, one after another: there’s no list of where each starts. After code 0xFF they go on from 0.'
                    ),
                    children: characters.fields,
                },
            ],
            preview: { kind: 'images', frames, palette, transparentIndex: 0 },
            wanted:
                [
                    map || !context.find ? '' : 'Open FONT.BIN (in the game’s DATA\\BIN) as well, to see which letters each character is.',
                    !colored || fpl || !context.find ? '' : 'Open FONTCOL.FPL (in the game’s DATA) as well, to draw it in its colors.',
                ]
                    .filter(Boolean)
                    .join(' ') || undefined,
            links,
            warnings,
        };
    },
};

export default parser;
