import { field } from '../../core/bytes';
import { bitsOf, FieldReader, type BitPart } from '../../core/field-reader';
import type { FormatParser, Link, TableRow } from '../../core/types';
import { d2kStrings } from './strings-sniff';
import { TILEATR_TILES } from './tables-sniff';

/**
 * Dune 2000's tile attributes (TILEATR1.BIN to TILEATR6.BIN, made by Intelligent Games): one for each tile set, which a
 * mission names beside it. 800 attributes, a 32-bit word of bits for each tile of the set, then 800 hints: the number of
 * a TEXT.UIB text shown for the tile, or -1. A tile set's bits say what may cross a tile and be built on it, and the
 * kind of ground it is (bits 29 to 31: a row of SPEED.BIN, which says how fast each kind of unit crosses it); the others
 * are what the game marks on a map's cells as it runs (who owns it, what's on it, its spice), and stay 0 here.
 *
 * As D2kEditor reads it (_tileset.pas) and names the bits (game_lists.ini, TileAtr; MIT), the ground kinds named as its
 * tileset editor has them; OpenD2K (src/formats/tileatr.hpp, GPL 3; facts only). That the ground kind is a row of
 * SPEED.BIN was checked here: D2kEditor's rock, dunes and rough rock have SPEED.BIN's rows 1, 2 and 4 as their speeds.
 */

/** What a tile set says of its tiles. The bits' names are D2kEditor's. */
const TILE_BITS: BitPart[] = [
    [13, 1, 'Vehicles can cross', 'Vehicles can pass', 'Whether tracked and wheeled units can drive over it.'],
    [14, 1, 'Infantry can cross', 'Infantry can pass', 'Whether soldiers can walk over it.'],
    [15, 1, 'Can be built on', 'Buildings can be placed, Rock craters', 'Whether buildings can stand on it. It’s rock, so explosions leave rock craters.'],
    [16, 1, 'Sandworms can cross', 'Sandworm can pass, Sand craters', 'Whether it’s sand: sandworms move under it, and explosions leave sand craters.'],
    [10, 1, 'Wall', 'Wall', 'Whether it’s a wall.'],
    [11, 1, 'Concrete', 'Concrete', 'Whether it’s a slab of concrete.'],
];
/** What the game marks on a map's cells as it runs: 0 in a tile set. */
const CELL_BITS: BitPart[] = [
    [0, 3, 'Owner', 'Building/Unit owner side', 'The side whose unit or building is on the cell.'],
    [3, 1, 'A unit on it', 'Occupied by Unit', 'Marked while a unit is there.'],
    [4, 1, 'A building on it', 'Occupied by Building', 'Marked while a building is there.'],
    [5, 5, 'Infantry on it', 'Occupied by Infantry', 'Which of a cell’s 5 places have a soldier in them, a bit each: middle, top right, bottom right, bottom left, top left.'],
    [12, 1, 'A crate on it', 'Occupied by Crate', 'Marked while a crate is there.'],
    [17, 3, 'Concrete’s owner', 'Concrete owner side', 'The side that laid the concrete.'],
    [20, 3, 'Spice', 'Spice amount', 'How much spice is left there.'],
    [23, 1, 'An aircraft over it', 'Occupied by Flying Unit', 'Marked while an aircraft is above it.'],
    [24, 1, 'A sandworm on it', 'Occupied by Sandworm', 'Marked while a sandworm is there.'],
    [25, 3, 'Second owner', 'Owner side 2', 'A second side the cell belongs to.'],
    [28, 1, 'A building’s exit', 'Building Exit', 'Marked where a building’s units come out.'],
].map(([shift, width, name, term, about]) => [shift, width, name, term, `${about} Set by the game as it runs, not by a tile set.`] as BitPart);
const GROUND: Record<number, string> = { 1: 'rock', 2: 'dunes', 4: 'rough rock' };

const TILE_NOTE = 'What one tile of the tile set is, a bit or more for each thing. Every cell of a map drawn with it starts out with these.';
const HINT_NOTE = 'The number of the text shown for this tile, counted from 0 in TEXT.UIB. -1 is none.';

/** What a tile allows, in words. */
function crossing(flags: number): string {
    const vehicles = flags & 0x2000;
    const infantry = flags & 0x4000;
    return vehicles && infantry ? 'anything can cross' : infantry ? 'infantry only' : vehicles ? 'vehicles only' : 'nothing can cross';
}

const parser: FormatParser = {
    parse(data, context) {
        if (data.length !== TILEATR_TILES * 8)
            throw new Error(`This isn’t a Dune 2000 TILEATR: it’s ${data.length.toLocaleString('en-US')} bytes, not ${(TILEATR_TILES * 8).toLocaleString('en-US')}.`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const warnings: string[] = [];
        const links: Link[] = [];

        // TEXT.UIB, for the hints; SPEED.BIN, for what each ground kind does to speed.
        const textFile = context.find?.('TEXT.UIB')[0];
        const speedFile = context.find?.('SPEED.BIN').find((c) => c.data.length === 384);
        if (context.find) {
            links.push({ name: 'TEXT.UIB', role: 'The hints’ texts', source: textFile?.source });
            links.push({ name: 'SPEED.BIN', role: 'How fast units cross each kind of ground', source: speedFile?.source });
        }
        const pairs = textFile ? d2kStrings(textFile.data, true) : null;
        const hintText = (n: number) => (pairs && n >= 0 && n * 2 + 1 < pairs.length ? pairs[n * 2 + 1].text : null);
        const speed = (ground: number) => {
            if (!speedFile) return '';
            const s = new DataView(speedFile.data.buffer, speedFile.data.byteOffset, speedFile.data.byteLength);
            return ['infantry', 'tracked', 'wheeled', 'flying'].map((k, i) => `${k} ×${Math.round(s.getFloat32((ground * 4 + i) * 4, true) * 100) / 100}`).join(', ');
        };

        const groundName = (g: number) => `${g}${GROUND[g] ? ` (${GROUND[g]})` : ''}`;
        const runtime = [...Array(TILEATR_TILES).keys()].filter((i) => view.getUint32(i * 4, true) & 0x1ffe03ff & ~0x800).length;
        if (runtime)
            warnings.push(`${runtime} ${runtime === 1 ? 'tile has' : 'tiles have'} bits set that the game sets on a map’s cells as it runs (an owner, what’s on it, spice): a tile set’s are 0.`);

        const attributes = new FieldReader(data, 0);
        const hints = new FieldReader(data, TILEATR_TILES * 4);
        let hinted = 0;
        const rows: TableRow[] = [];
        const grounds = new Map<number, number>();
        for (let i = 0; i < TILEATR_TILES; i++) {
            const flags = view.getUint32(i * 4, true);
            const ground = flags >>> 29;
            grounds.set(ground, (grounds.get(ground) ?? 0) + 1);
            const said = [crossing(flags), ...(flags & 0x8000 ? ['buildable'] : []), ...(flags & 0x10000 ? ['sand'] : []), ...(flags & 0x800 ? ['concrete'] : []), `ground ${groundName(ground)}`];
            attributes.bits(
                `Tile ${i}`,
                `TileAtr[${i}]`,
                4,
                [
                    ...TILE_BITS,
                    [29, 3, 'Kind of ground', 'Terrain type', 'A row of SPEED.BIN, counted from 0: how fast each kind of unit crosses it.', groundName],
                    ...CELL_BITS.filter(([shift, width]) => bitsOf(flags, shift, width)),
                ],
                TILE_NOTE,
                () => said.join(', ')
            );
            const hint = view.getInt32(TILEATR_TILES * 4 + i * 4, true);
            const text = hintText(hint);
            if (hint >= 0) hinted++;
            hints.i32(`Tile ${i}`, undefined, { show: () => (hint < 0 ? 'None' : text ? `“${text}” (${hint})` : `Text ${hint}`), note: HINT_NOTE });
            rows.push({
                group: flags & 0x8000 ? 'Buildable' : flags & 0x6000 ? 'Can be crossed' : 'Can’t be crossed',
                cells: {
                    tile: String(i),
                    crossing: crossing(flags),
                    build: flags & 0x8000 ? 'yes' : '',
                    sand: flags & 0x10000 ? 'yes' : '',
                    ground: groundName(ground),
                    hint: hint < 0 ? '' : (text ?? String(hint)),
                },
            });
        }

        return {
            title: 'Tile attributes (Dune 2000)',
            summary: [
                ['Tiles', TILEATR_TILES.toLocaleString('en-US')],
                [
                    'Kinds of ground',
                    [...grounds]
                        .sort((a, b) => a[0] - b[0])
                        .map(([g, n]) => `${groundName(g)}: ${n.toLocaleString('en-US')} tiles${speedFile ? ` (${speed(g)})` : ''}`)
                        .join('; '),
                ],
                ['Hints', `${hinted} tiles have one`],
            ],
            fields: [
                {
                    ...field(
                        'Attributes',
                        0,
                        TILEATR_TILES * 4,
                        `${TILEATR_TILES} tiles, 32 bits each`,
                        'What may cross each of the tile set’s tiles and be built on it, and what kind of ground it is.'
                    ),
                    children: attributes.fields,
                },
                {
                    ...field(
                        'Hints',
                        TILEATR_TILES * 4,
                        TILEATR_TILES * 4,
                        `${hinted} of ${TILEATR_TILES} tiles have one`,
                        'What the game says a tile is when the pointer rests on it, such as “Spice”. A text of TEXT.UIB for each tile.'
                    ),
                    children: hints.fields,
                },
            ],
            preview: {
                kind: 'table',
                columns: [
                    { key: 'tile', label: 'Tile', numeric: true },
                    { key: 'crossing', label: 'Crossing' },
                    { key: 'build', label: 'Buildable' },
                    { key: 'sand', label: 'Sand' },
                    { key: 'ground', label: 'Ground (SPEED.BIN row)' },
                    { key: 'hint', label: 'Hint' },
                ],
                groups: ['Buildable', 'Can be crossed', 'Can’t be crossed'],
                rows,
            },
            links,
            wanted: context.find && !speedFile ? 'Open SPEED.BIN (in DATA\\BIN) as well, to see how fast units cross each kind of ground.' : undefined,
            warnings,
        };
    },
};

export default parser;
