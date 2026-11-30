import { field } from '../../core/bytes';
import type { Field, FormatParser, Link, Preview } from '../../core/types';
import { egaPalette, expandPalette } from '../westwood/vga';
import { companion, stemOf } from './common';
import { sniffVcn, VCN_HEADER } from './sniff';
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

        const tileFields: Field[] = Array.from({ length: tiles.count }, (_, t) => field(`Tile ${t}`, VCN_HEADER + t * 32, 32, t === 0 ? 'empty: see-through' : '8 × 8'));
        const colorList = (c: Uint8Array) => [...c].join(', ');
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
            fields: [
                field('Tiles', 0, 2, tiles.count),
                field(
                    'Floor and ceiling colors',
                    2,
                    16,
                    tiles.ega ? 'none' : colorList(tiles.back),
                    tiles.ega ? 'Empty in the EGA version: its pixels are the EGA’s colors.' : 'What a pixel of 0 to 15 is in the level’s palette, in the tiles the floor and ceiling are made of.'
                ),
                field(
                    'Wall colors',
                    18,
                    16,
                    tiles.ega ? 'none' : colorList(tiles.wall),
                    tiles.ega ? 'Empty in the EGA version.' : 'The same for the walls’ tiles. Color 0 is see-through where a wall is drawn over the floor.'
                ),
                {
                    name: 'Tile pixels',
                    offset: VCN_HEADER,
                    length: data.length - VCN_HEADER,
                    value: `${tiles.count} tiles`,
                    note: '8 rows of 4 bytes, two pixels a byte, the left one in the top half.',
                    children: tileFields,
                },
            ],
            preview,
            links,
            wanted: tiles.ega || palette || !context.find || !stem ? undefined : `Open ${stem}.PAL (in the same EOBDATA PAK) as well, to see the tiles in their colors.`,
            end: data.length,
            warnings: [],
        };
    },
};

export default parser;
