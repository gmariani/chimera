import { laidOut } from '../../core/blocks';
import { bytesLabel, field } from '../../core/bytes';
import { FieldReader, h, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { Field, FormatParser, IndexedImage } from '../../core/types';
import { templateOf } from './templates';
import { EMPTY_CELL as EMPTY, readTileSet } from './tileset';

/**
 * Terrain tile sets (.tem, .des, .win, .sno, .int, and .icn). One file is one
 * template: a block of cells, say a 3×3 piece of shore. The file holds each
 * distinct 24×24 tile once, then a map saying which tile goes in each cell
 * (0xFF: the cell is empty). Templates of 1×1 cells with several tiles, like
 * CLEAR1, are variants the game picks between.
 *
 * TD's header is 32 bytes; RA's is 40, adding the template's width and height
 * (TD keeps those in the game's code, so they come from a table here).
 *
 * The fields' terms are the header's own names (IControl_Type in RA's TILE.H),
 * and the kinds of ground are as ModdingWiki's pages give them:
 * https://moddingwiki.shikadi.net/wiki/Command_%26_Conquer_Tileset_Format and
 * https://moddingwiki.shikadi.net/wiki/Command_%26_Conquer:_Red_Alert_Tileset_Format
 */

/** The kinds of ground: each is the color the artist marked it with, numbered as in the EGA's palette. */
const LAND: Record<number, [name: string, note: string]> = {
    0: ['Clear', 'Open ground, or an empty cell.'],
    3: ['Clear', 'Open ground: it can be built on.'],
    6: ['Beach', 'Sand by the water. It can’t be built on.'],
    8: ['Rock', 'Nothing can cross it.'],
    9: ['Road', 'Units move faster on it.'],
    10: ['Water', 'Ships can cross it.'],
    11: ['River', 'Water too shallow for ships.'],
    14: ['Rough', 'Rough ground. It can’t be built on.'],
};

const parser: FormatParser = {
    parse(data, context) {
        const set = readTileSet(data);
        if (!set) throw new Error("This isn't a tile set the app understands.");
        const { game, width, height, count, icons, map, trans, colorMap } = set.layout;
        const tileSize = width * height;
        const physical = set.tiles.length;
        const warnings: string[] = [];

        const tiles: IndexedImage[] = set.tiles.map((pixels) => ({ width, height, pixels }));
        const { cells } = set;
        const missing = cells.filter((c) => c !== EMPTY && c >= physical);
        if (missing.length) warnings.push(`${missing.length} cells name tiles that aren't in the file.`);

        // How many cells wide the template is: RA says; for TD, the table of templates does, when the name is known.
        const template = templateOf(context.name, game);
        const [columns, rows] = game === 'ra' ? [set.layout.mapWidth, set.layout.mapHeight] : [template?.width, template?.height];
        const sized = columns !== undefined && rows !== undefined;
        const variants = sized && columns * rows === 1 && count > 1;
        // Lay the cells out as the template looks in the game; otherwise just show each tile.
        const grid = sized && columns * rows === count && count > 1;
        const blank = new Uint8Array(tileSize);
        const frames = grid ? cells.map((c) => (c === EMPTY || c >= physical ? { width, height, pixels: blank } : tiles[c])) : tiles;

        const place = (v: number) => (v ? `Byte ${n(v)}` : 'None');
        const r = new FieldReader(data, 0);
        r.group(
            'Header',
            'IControl_Type',
            () => {
                r.u16('Tile width', 'Width', { note: 'In pixels. Always 24 in the games.' });
                r.u16('Tile height', 'Height', { note: 'In pixels. Always 24 in the games.' });
                r.u16('Cells', 'Count', { note: 'How many cells the piece of terrain has, or how many versions of a single cell the game can choose from.' });
                r.u16('Loaded', 'Allocated', { note: 'Always 0 in a file. The game writes here once it has loaded the tiles.' });
                if (game === 'ra') {
                    r.u16('Width in cells', 'MapWidth', { note: 'How many cells wide the piece of terrain is.' });
                    r.u16('Height in cells', 'MapHeight', { note: 'How many cells high.' });
                }
                r.u32('Size', 'Size', { show: bytesLabel, note: 'How long the whole file is.' });
                r.u32('Where the tiles are', 'Icons', { show: place, note: 'From the start of the file, as all the places here are.' });
                r.u32('Where the palettes are', 'Palettes', { show: place, note: 'Left from Dune II, whose tiles had short palettes. The game doesn’t use it.' });
                r.u32('Where the color tables are', 'Remaps', {
                    show: (v) => (v ? `Not a place (${h(v, 8)})` : 'None'),
                    note: 'Left from Dune II too. The tool that wrote the file left something meaningless here.',
                });
                r.u32('Where the see-through marks are', 'TransFlag', { show: place, note: 'One for each tile.' });
                if (game === 'ra') r.u32('Where the kinds of ground are', 'ColorMap', { show: place, note: 'One for each cell.' });
                r.u32('Where the cells are', 'Map', { show: place, note: 'Which tile goes in each cell.' });
            },
            'How big the piece of terrain is, and where each part of the file starts.'
        );

        const cellName = (i: number) => (grid ? `Cell ${i % columns!}, ${Math.floor(i / columns!)}` : variants ? `Version ${i + 1}` : `Cell ${i + 1}`);
        const list = (name: string, term: string, at: number, length: number, value: string, note: string, each: (i: number) => Field, step = 1): Field => {
            const items = new Listed('The rest');
            for (let i = 0; i < Math.floor(length / step); i++) items.add(each(i), () => []);
            return { ...field(name, at, length, value, note, term), children: items.fields };
        };
        const blocks: Field[] = [
            list(
                'Tiles',
                'Icons',
                icons,
                physical * tileSize,
                `${n(physical)} of ${width} × ${height}`,
                'What the tiles look like. Cells that look the same share one.',
                (i) => field(`Tile ${i}`, icons + i * tileSize, tileSize, `${width} × ${height}`, 'Row by row, a byte per pixel: its color in the palette.'),
                tileSize
            ),
            list(
                'Cells',
                'Map',
                map,
                count,
                `${n(count)} cell${count === 1 ? '' : 's'}`,
                grid ? `Which tile goes in each cell, row by row, ${columns} to a row.` : 'Which tile goes in each cell.',
                (i) =>
                    field(
                        cellName(i),
                        map + i,
                        1,
                        cells[i] === EMPTY ? 'Empty' : `Tile ${cells[i]}`,
                        cells[i] === EMPTY ? 'Not part of the piece: the map shows what was there before.' : 'The tile shown here, counting from 0.',
                        undefined,
                        cells[i]
                    )
            ),
        ];
        const transEnd = Math.min(data.length, trans + physical);
        if (transEnd > trans)
            blocks.push(
                list(
                    'See-through marks',
                    'TransFlag',
                    trans,
                    transEnd - trans,
                    `${n(transEnd - trans)} tiles`,
                    'Whether color 0 of each tile lets what’s under it show, as in the shroud’s edges.',
                    (i) =>
                        field(
                            `Tile ${i}`,
                            trans + i,
                            1,
                            data[trans + i] ? 'See-through' : 'Solid',
                            data[trans + i] ? 'Pixels of value 0 are left undrawn.' : 'Every pixel is drawn.',
                            undefined,
                            data[trans + i]
                        )
                )
            );
        // RA's marks lie after the see-through ones, one for each cell of the template, to the end of the file.
        if (game === 'ra' && colorMap && colorMap < data.length)
            blocks.push(
                list(
                    'Kinds of ground',
                    'ColorMap',
                    colorMap,
                    data.length - colorMap,
                    `${n(data.length - colorMap)} cells`,
                    'What the ground is in each cell: whether it can be crossed and built on, and its color on the radar.',
                    (i) => {
                        const v = data[colorMap + i];
                        const [name, note] = LAND[v] ?? ['Clear', 'A number the game’s own tiles don’t use, which it takes as open ground.'];
                        return field(variants || data.length - colorMap === 1 ? 'Every version' : cellName(i), colorMap + i, 1, name, note, undefined, v);
                    }
                )
            );
        const fields: Field[] = [...r.fields, ...laidOut(data, blocks, game === 'ra' ? 40 : 32, data.length)];

        return {
            title: `Tile set (${game === 'ra' ? 'RA' : 'TD'})`,
            summary: [
                ['Template', `${template ? `${template.name}, ` : ''}${sized ? `${columns} × ${rows} cells` : 'size unknown without the file name'}`],
                ['Tiles', `${physical} of ${width} × ${height}`],
                ['Cells', `${count}${cells.includes(EMPTY) ? `, ${cells.filter((c) => c === EMPTY).length} empty` : ''}`],
                ...(variants ? [['Variants', 'The game picks one of these tiles for each cell'] as [string, string]] : []),
            ],
            fields,
            preview: { kind: 'images', frames, transparentIndex: 0, columns: grid ? columns : undefined },
            warnings,
        };
    },
};

export default parser;
