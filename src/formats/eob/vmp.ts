import { field } from '../../core/bytes';
import { maxOf } from '../../core/math';
import type { Field, FormatParser, Link, Preview } from '../../core/types';
import { egaPalette, expandPalette } from '../westwood/vga';
import { companion, stemOf } from './common';
import { BACKDROP, sniffVcn, sniffVmp, WALL_TILES } from './sniff';
import { CORRIDOR, drawView, FACING, readTiles, VIEW_COLUMNS, VIEW_ROWS, viewTiles } from './view';

/**
 * Eye of the Beholder's view of the dungeon (.VMP; .EMP for EGA), one for each kind of dungeon: which of the matching
 * .VCN's tiles go where in the 22 × 15-tile window. The first 330 numbers are the floor and ceiling, row by row; then
 * 431 for each kind of wall (Eye of the Beholder has 6: two solid walls, a doorway, stairs up, stairs down, a portal),
 * every place in view that kind of wall can be drawn at. A number's top bit draws the tile over the floor and ceiling
 * (its color 0 letting them show), the next mirrors it, the other 14 are the tile. 0 leaves what's behind.
 * See https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_VMP_Format.
 */

const KINDS = ['solid wall', 'solid wall (the second kind)', 'doorway', 'stairs up', 'stairs down', 'portal'];

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffVmp(data)) throw new Error('This isn’t Eye of the Beholder’s view of the dungeon (VMP): its count has to be 330 and 431 for each kind of wall, and make up the file.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const count = view.getUint16(0, true);
        const vmp = Uint16Array.from({ length: count }, (_, i) => view.getUint16(2 + i * 2, true));
        const kinds = (count - BACKDROP) / WALL_TILES;
        const ega = /\.emp$/i.test(context.name ?? '');
        const stem = stemOf(context.name);

        // The tiles (packed, in the same PAK) and the palette, to draw it.
        const links: Link[] = [];
        let tiles;
        let palette: Uint8Array | undefined;
        if (stem && context.find) {
            const tileName = `${stem}.${ega ? 'ECN' : 'VCN'}`;
            const found = companion(context.find, tileName, sniffVcn);
            links.push({ name: tileName, role: 'Tiles', source: found?.source });
            if (found) tiles = readTiles(found.data);
            if (tiles?.ega) palette = egaPalette();
            else {
                const pal = companion(context.find, `${stem}.PAL`, (d) => d.length === 768);
                links.push({ name: `${stem}.PAL`, role: 'Palette', source: pal?.source });
                if (pal) palette = expandPalette(pal.data);
            }
        }
        const highest = maxOf(vmp.map((v) => v & 0x3fff));
        const warnings: string[] = [];
        if (tiles && highest >= tiles.count)
            warnings.push(`It uses tile ${highest}, but ${stem}.${ega ? 'ECN' : 'VCN'} has only ${tiles.count}: the game would draw what follows the tiles in its memory.`);

        let preview: Preview | undefined;
        if (tiles && palette) {
            const items = [{ title: 'Floor and ceiling', preview: { kind: 'images', frames: [drawView(tiles, vmp, new Uint16Array(BACKDROP))], palette } as Preview }];
            for (let k = 1; k <= kinds; k++) {
                const name = KINDS[k - 1] ?? `wall ${k}`;
                items.push({ title: `Wall ${k} (${name}): down a corridor`, preview: { kind: 'images', frames: [drawView(tiles, vmp, viewTiles(vmp, k, CORRIDOR))], palette } });
                items.push({ title: `Wall ${k} (${name}): in front`, preview: { kind: 'images', frames: [drawView(tiles, vmp, viewTiles(vmp, k, FACING))], palette } });
            }
            preview = { kind: 'stack', items };
        }

        const rows: Field[] = Array.from({ length: VIEW_ROWS }, (_, r) => {
            const at = 2 + r * VIEW_COLUMNS * 2;
            return field(`Row ${r + 1}`, at, VIEW_COLUMNS * 2, [...vmp.subarray(r * VIEW_COLUMNS, (r + 1) * VIEW_COLUMNS)].map((v) => v & 0x3fff).join(' '));
        });
        const wallFields: Field[] = Array.from({ length: kinds }, (_, k) =>
            field(`Wall ${k + 1}`, 2 + (BACKDROP + k * WALL_TILES) * 2, WALL_TILES * 2, KINDS[k] ?? 'a kind the game doesn’t have', 'Its tiles at each of the 25 places in view a wall can be.')
        );
        return {
            title: `View of the dungeon (Eye of the Beholder ${ega ? 'EMP, EGA' : 'VMP'})`,
            summary: [
                ['Kinds of wall', kinds.toLocaleString('en-US')],
                ['Tile numbers', count.toLocaleString('en-US')],
                ['Tiles used', `up to ${highest.toLocaleString('en-US')}`],
            ],
            fields: [
                field('Count', 0, 2, count, '330 for the floor and ceiling, and 431 for each kind of wall.'),
                {
                    name: 'Floor and ceiling',
                    offset: 2,
                    length: BACKDROP * 2,
                    value: '22 × 15 tiles',
                    note: 'The game mirrors it on every other step, so the floor seems to move.',
                    children: rows,
                },
                { name: 'Walls', offset: 2 + BACKDROP * 2, length: kinds * WALL_TILES * 2, value: `${kinds} kinds`, children: wallFields },
            ],
            preview,
            links,
            wanted:
                preview || !context.find || !stem ? undefined : `Open ${stem}.${ega ? 'ECN' : 'VCN'}${ega ? '' : ` and ${stem}.PAL`} as well (they’re in the same EOBDATA PAK), to see the view drawn.`,
            end: data.length,
            warnings,
        };
    },
};

export default parser;
