import { Budget, FieldReader, notBrokenDown, plural, type BitPart } from '../../core/field-reader';
import { maxOf } from '../../core/math';
import type { FormatParser, Link, Preview } from '../../core/types';
import { egaPalette, expandPalette } from '../westwood/vga';
import { companion, stemOf } from './common';
import { BACKDROP, sniffVcn, sniffVmp, WALL_TILES } from './sniff';
import { CORRIDOR, drawView, FACING, readTiles, VIEW_COLUMNS, VIEW_ROWS, viewTiles, WALL_PLACES } from './view';

/**
 * Eye of the Beholder's view of the dungeon (.VMP; .EMP for EGA), one for each kind of dungeon: which of the matching
 * .VCN's tiles go where in the 22 × 15-tile window. The first 330 numbers are the floor and ceiling, row by row; then
 * 431 for each kind of wall (Eye of the Beholder has 6: two solid walls, a doorway, stairs up, stairs down, a portal),
 * every place in view that kind of wall can be drawn at. A number's top bit draws the tile over the floor and ceiling
 * (its color 0 letting them show), the next mirrors it, the other 14 are the tile. 0 leaves what's behind.
 * See https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_VMP_Format.
 */

const KINDS = ['solid wall', 'solid wall (the second kind)', 'doorway', 'stairs up', 'stairs down', 'portal'];

const TILE: BitPart[] = [
    [0, 14, 'Tile', 'tile_index', 'Which of the .VCN’s tiles goes here, counted from 0. Tile 0 is empty.', (v) => (v ? `tile ${v}` : 'nothing (0)')],
    [14, 1, 'Mirrored', 'mirror_x', 'The tile is drawn as in a mirror, left to right.'],
    [15, 1, 'Over the background', 'z-mask', 'The floor and ceiling show through where the tile’s color is 0. Without it, the tile covers them.'],
];
const tileWords = (v: number) => (v & 0x3fff ? `tile ${v & 0x3fff}${v & 0x4000 ? ', mirrored' : ''}${v & 0x8000 ? ', over the background' : ''}` : 'nothing (0)');

/** Which of the 25 places in view each of a wall's 431 numbers is first drawn for. Several places share theirs. */
const PLACE_OF: string[] = (() => {
    const out: string[] = [];
    for (const [place, [start, , height, width, skip]] of Object.entries(WALL_PLACES))
        for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) out[start + row * (width + skip) + col] ??= `${where(place)}, row ${row + 1}, column ${col + 1}`;
    return out;
})();
/** A place in the view in words: how far ahead the cell is, how far to the side, and which side of it is seen. */
function where(place: string): string {
    const letter = 'ABCDEFGHIJKLMNOPQ'.indexOf(place[0]);
    const [ahead, across] = letter < 7 ? [3, letter - 3] : letter < 12 ? [2, letter - 9] : letter < 15 ? [1, letter - 13] : [0, letter === 15 ? -1 : 1];
    const side = across ? `${plural(Math.abs(across), 'cell')} to the ${across < 0 ? 'left' : 'right'}` : '';
    const far = ahead ? `${plural(ahead, 'cell')} ahead` : '';
    return `${[far, side].filter(Boolean).join(' and ')}, seen from the ${place.endsWith('south') ? 'front' : 'side'}`;
}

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

        const r = new FieldReader(data, 0);
        const budget = new Budget();
        r.u16('Number of tile numbers', 'index_count', { note: 'How many tile numbers follow, 2 bytes each: 330 for the floor and ceiling, and 431 for each kind of wall.' });
        const tile = (name: string, term: string, note: string) => r.bits(name, term, 2, TILE, note, tileWords);
        r.group(
            'Floor and ceiling',
            'indices',
            () => {
                for (let y = 0; y < VIEW_ROWS; y++)
                    r.group(
                        `Row ${y + 1}`,
                        undefined,
                        () => {
                            for (let x = 0; x < VIEW_COLUMNS; x++) tile(`Column ${x + 1}`, `indices[${y * VIEW_COLUMNS + x}]`, 'The tile drawn here, 8 × 8 pixels.');
                            return `${VIEW_COLUMNS} tiles`;
                        },
                        'A row of the view, from left to right.'
                    );
                return '22 × 15 tiles';
            },
            'The tiles behind everything else, row by row from the top. The game mirrors them on every other step, so that the floor seems to move.'
        );
        budget.take(...r.fields);
        r.group(
            'Walls',
            'indices',
            () => {
                for (let k = 0; k < kinds; k++) {
                    if (budget.left < WALL_TILES * 4 + 1) {
                        r.push(notBrokenDown(r.at, data.length - r.at, plural(kinds - k, 'kind of wall', 'kinds of wall')));
                        r.at = data.length;
                        break;
                    }
                    const f = r.group(
                        `Wall ${k + 1}`,
                        undefined,
                        () => {
                            for (let i = 0; i < WALL_TILES; i++) {
                                const place = PLACE_OF[i];
                                tile(
                                    `Tile ${i}`,
                                    `indices[${BACKDROP + k * WALL_TILES + i}]`,
                                    place ? `Drawn when this wall is ${place}. Other places the same distance away can use it too.` : 'Not drawn: no place in the view uses this one.'
                                );
                            }
                            return KINDS[k] ?? 'a kind the game doesn’t have';
                        },
                        'One kind of wall as it’s seen from each of the 25 places in view a wall can be at. A maze number’s kind, in the level’s .INF, is this number.'
                    );
                    if (f) budget.take(f);
                }
                return plural(kinds, 'kind');
            },
            'The tiles of each kind of wall, 431 for each.'
        );
        return {
            title: `View of the dungeon (Eye of the Beholder ${ega ? 'EMP, EGA' : 'VMP'})`,
            summary: [
                ['Kinds of wall', kinds.toLocaleString('en-US')],
                ['Tile numbers', count.toLocaleString('en-US')],
                ['Tiles used', `up to ${highest.toLocaleString('en-US')}`],
            ],
            fields: r.fields,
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
