import { Budget, FieldReader, plural, within } from '../../core/field-reader';
import type { FormatParser, Link, Preview } from '../../core/types';
import { egaPalette, expandPalette } from '../westwood/vga';
import { companion, stemOf } from './common';
import { sniffVcn } from './sniff';
import { readTiles, tileSheet } from './view';

/**
 * Eye of the Beholder's wall tiles (.VCN; .ECN for EGA), one set for each kind of dungeon (BRICK, BLUE, GREEN, DROW,
 * XANATHA): 8 × 8 tiles, 4 bits a pixel, that the matching .VMP puts together into the view of the dungeon. Before the
 * tiles, two tables of 16 colors (numbers in the level's palette, the .PAL of the same name): the floor and ceiling's,
 * and the walls'. The EGA version leaves both empty: its pixels are the EGA's 16 colors. The game packs the file as a
 * CPS picture is packed; this is what's inside.
 * See https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_VCN_Format.
 */

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffVcn(data))
            throw new Error('This isn’t Eye of the Beholder’s wall tiles (VCN): its tile count, times 32 bytes a tile, has to make up the file after its 34-byte header, the first tile empty.');
        const tiles = readTiles(data);
        const stem = stemOf(context.name);
        const links: Link[] = [];
        let palette: Uint8Array | undefined;
        if (tiles.ega) palette = egaPalette();
        else if (stem) {
            const pal = companion(context.find, `${stem}.PAL`, (d) => d.length === 768);
            if (context.find) links.push({ name: `${stem}.PAL`, role: 'Palette', source: pal?.source });
            if (pal) palette = expandPalette(pal.data);
        }

        const r = new FieldReader(data, 0);
        r.u16('Number of tiles', 'tile_count', { note: 'How many tiles follow, 32 bytes each.' });
        const colors = (name: string, term: string, what: string) =>
            r.group(
                name,
                term,
                () => {
                    const list = [...data.subarray(r.at, r.at + 16)];
                    for (let i = 0; i < 16; i++)
                        r.u8(`Color ${i}`, `${term}[${i}]`, {
                            note: tiles.ega ? 'Left at 0 in the EGA version.' : `The color a pixel of ${i} has in ${what}: a number in the level’s palette, counted from 0.`,
                        });
                    return tiles.ega ? 'not used' : list.join(', ');
                },
                tiles.ega
                    ? 'Empty in the EGA version: its pixels are the EGA’s 16 colors themselves.'
                    : `The 16 colors of ${what}. A pixel only has 4 bits, so it picks one of these, and that picks one of the palette’s 256.`
            );
        colors('Floor and ceiling colors', 'back_palette', 'the floor and ceiling');
        colors('Wall colors', 'wall_palette', 'the walls');
        const budget = new Budget();
        r.group(
            'Tiles',
            'blocks',
            () => {
                for (let t = 0; t < tiles.count; t++) {
                    const more = within(r, budget, data.length, plural(tiles.count - t, 'tile'), () =>
                        r.group(
                            `Tile ${t}`,
                            `blocks[${t}]`,
                            () => {
                                for (let y = 0; y < 8; y++) {
                                    const row = [...data.subarray(r.at, r.at + 4)].flatMap((b) => [b >> 4, b & 15]);
                                    r.bytes(
                                        `Row ${y + 1}`,
                                        `pixels[${y}]`,
                                        4,
                                        'Eight pixels from left to right, 4 bits each, as numbers in the 16 colors above. The first of each two is in the byte’s high half.'
                                    );
                                    r.fields[y].value = row.join(' ');
                                }
                                return t === 0 ? 'empty' : '8 × 8 pixels';
                            },
                            t === 0 ? 'The first tile is always empty: the view uses 0 where it draws nothing.' : 'A piece of the view, 8 × 8 pixels. The .VMP says where it goes, by this number.'
                        )
                    );
                    if (!more) break;
                }
                return plural(tiles.count, 'tile');
            },
            'The pieces the view of the dungeon is put together from. Each can be used in many places.'
        );
        // Without the palette, the 16 colors of a table are shown as grays, darkest first.
        const grays = new Uint8Array(768);
        for (let i = 0; i < 16; i++) grays.fill(i * 17, i * 3, i * 3 + 3);
        const identity = Uint8Array.from({ length: 16 }, (_, i) => i);
        const sheet = (colors: Uint8Array) => tileSheet(tiles, palette ? colors : identity);
        const preview: Preview = tiles.ega
            ? { kind: 'images', frames: [sheet(identity)], palette }
            : {
                  kind: 'stack',
                  items: [
                      { title: 'In the walls’ colors', preview: { kind: 'images', frames: [sheet(tiles.wall)], palette: palette ?? grays } },
                      { title: 'In the floor and ceiling’s colors', preview: { kind: 'images', frames: [sheet(tiles.back)], palette: palette ?? grays } },
                  ],
              };

        return {
            title: `Wall tiles (Eye of the Beholder ${tiles.ega ? 'ECN, EGA' : 'VCN'})`,
            summary: [
                ['Tiles', tiles.count.toLocaleString('en-US')],
                ['Colors', tiles.ega ? 'The EGA’s 16' : palette ? `From ${stem}.PAL` : 'Grays: the level’s palette isn’t open'],
            ],
            fields: r.fields,
            preview,
            links,
            wanted: tiles.ega || palette || !context.find || !stem ? undefined : `Open ${stem}.PAL (in the same EOBDATA PAK) as well, to see the tiles in their colors.`,
            end: data.length,
            warnings: [],
        };
    },
};

export default parser;
