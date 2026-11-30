import { field } from '../../core/bytes';
import type { Field, FormatParser, Link, TableRow } from '../../core/types';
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

const BITS = [
    'owner side (bit 1)',
    'owner side (bit 2)',
    'owner side (bit 3)',
    'a unit on it',
    'a building on it',
    'infantry on it (middle)',
    'infantry on it (top right)',
    'infantry on it (bottom right)',
    'infantry on it (bottom left)',
    'infantry on it (top left)',
    'wall',
    'concrete',
    'a crate on it',
    'vehicles can cross',
    'infantry can cross',
    'buildings can go on it (and rock craters)',
    'sandworms can cross (and sand craters)',
    'concrete owner (bit 1)',
    'concrete owner (bit 2)',
    'concrete owner (bit 3)',
    'spice (bit 1)',
    'spice (bit 2)',
    'spice (bit 3)',
    'an aircraft over it',
    'a sandworm on it',
    'second owner (bit 1)',
    'second owner (bit 2)',
    'second owner (bit 3)',
    'a building’s exit',
];
const GROUND: Record<number, string> = { 1: 'rock', 2: 'dunes', 4: 'rough rock' };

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

        const attributeFields: Field[] = [];
        const hintFields: Field[] = [];
        const rows: TableRow[] = [];
        const grounds = new Map<number, number>();
        for (let i = 0; i < TILEATR_TILES; i++) {
            const flags = view.getUint32(i * 4, true);
            const ground = flags >>> 29;
            grounds.set(ground, (grounds.get(ground) ?? 0) + 1);
            const said = [crossing(flags), ...(flags & 0x8000 ? ['buildable'] : []), ...(flags & 0x10000 ? ['sand'] : []), ...(flags & 0x800 ? ['concrete'] : []), `ground ${groundName(ground)}`];
            attributeFields.push({
                name: `Tile ${i}`,
                offset: i * 4,
                length: 4,
                value: said.join(', '),
                note: `0x${flags.toString(16).padStart(8, '0')}: ${BITS.filter((_, b) => flags & (1 << b)).join(', ') || 'no flags'}.`,
            });
            const hint = view.getInt32(TILEATR_TILES * 4 + i * 4, true);
            const text = hintText(hint);
            hintFields.push(field(`Tile ${i}`, TILEATR_TILES * 4 + i * 4, 4, hint < 0 ? 'none' : `${hint}${text ? `: “${text}”` : ''}`));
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
                ['Hints', `${hintFields.filter((f) => f.value !== 'none').length} tiles have one`],
            ],
            fields: [
                { name: 'Attributes', offset: 0, length: TILEATR_TILES * 4, value: 'a 32-bit word of bits for each tile', children: attributeFields },
                { name: 'Hints', offset: TILEATR_TILES * 4, length: TILEATR_TILES * 4, value: 'a text of TEXT.UIB for each tile, or -1', children: hintFields },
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
