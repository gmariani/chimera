import { field } from '../../core/bytes';
import { FieldReader, n as count } from '../../core/field-reader';
import { MAX_PIXELS, pixelBuffer } from '../../core/limits';
import type { FormatParser, IndexedImage, Link, Preview } from '../../core/types';
import { drawLabel, nearest } from '../westwood/map-labels';
import { expandPalette } from '../westwood/vga';
import { r8Frames } from './graphics-sniff';
import { d2kStrings } from './strings-sniff';
import { templateNames, titleCase, type TemplateNames } from './templates-layout';

/**
 * Dune 2000's maps (.MAP, made by Intelligent Games): the campaign's, each beside its mission (_A1V1.MIS beside
 * A1V1.MAP), and the multiplayer ones, which have none. A 16-bit width and height, then 4 bytes per cell, row by row: a
 * tile word (the tile, one of the 800 32 × 32 tiles of a tile set, BLOX*.R8) and a special number, which puts something
 * on the cell when the map starts. 1 and 2 are thin and thick spice, 23 where a player starts and 41 to 45 spice blooms;
 * the rest are TILEDATA.BIN's, a 4-byte entry for each of 1,000 numbers: a 16-bit index (of a unit or building group),
 * its side and its kind. A number with no entry places nothing. The community patch (D2kEditor 3 and its game) adds
 * numbers from 0x1000 up that say what they place themselves, and concrete and spice in the tile word's top 4 bits.
 *
 * The map doesn't name its tile set: its mission does (a 200-byte name at 66,968 in the 68,066-byte .MIS), and maps
 * without one use BLOXBGBS, as all of the game's multiplayer maps do.
 *
 * The layout as OpenRA reads it (D2kMapImporter.cs in its D2k mod, GPL 3; facts only, no code taken), with its table
 * of what each number places, checked against TILEDATA.BIN (which corrects it at 720, the Mercenaries' engineer, and
 * adds 218, 418 and 665); TILEDATA.BIN's kinds, the patch's numbers and tile bits, and the blooms' bursts as D2kEditor
 * reads them (_structures.pas, _renderer.pas, misc_objects.ini; MIT) and OpenD2K documents them (docs/formats.md, GPL 3;
 * facts only); the special numbers built into the game, the tile set's place in the mission and BLOXBGBS for the
 * multiplayer maps as the Dune 2000 community's forums (forum.dune2k.com) describe them. Names are the game's own, from
 * its TEXT.UIB, or Templates.bin's when it's among the files in use. Checked against all 69 of Dune 2000's maps.
 */

/** Cells whose tile and number are fields of their own, at most (the game's biggest map has 16,384); cells listed at all; rows. */
const MOST_SPLIT = 20_000;
const MOST_CELLS = 60_000;
const MOST_ROWS = 5_000;
const sentence = (s: string) => s[0].toUpperCase() + s.slice(1);

const TILE = 32;
/** Tiles in a tile set. */
const TILES = 800;
/** Where a mission keeps its tile set's name, and how long a mission is when it does. */
const MISSION_TILE_SET = 66968;
const MISSION_LENGTH = 68066;

const SIDES = ['Atreides', 'Harkonnen', 'Ordos', 'Emperor', 'Fremen', 'Smugglers', 'Mercenaries', 'Sandworms'];
/** Each side's color on the game's own minimap, as OpenRA has them; the sandworms a purple that stands out from the sand. */
const SIDE_COLORS: [number, number, number][] = [
    [90, 115, 148],
    [214, 74, 66],
    [90, 148, 115],
    [115, 0, 123],
    [132, 132, 132],
    [123, 41, 16],
    [156, 132, 8],
    [170, 70, 190],
];

/** Buildings and units by their number in TILEDATA.BIN, as TEXT.UIB names them. */
const BUILDINGS: Record<number, string> = {
    0: 'Construction Yard',
    1: 'Concrete',
    2: 'Concrete (second kind)',
    3: 'Wind Trap',
    4: 'Barracks',
    5: 'Sietch',
    6: 'Wall',
    7: 'Refinery',
    8: 'Gun Turret',
    9: 'Outpost',
    10: 'Rocket Turret',
    11: 'High Tech Factory',
    12: 'High Tech Factory',
    13: 'Light Factory',
    14: 'Silo',
    15: 'Heavy Factory',
    16: 'Starport',
    17: 'Repair Pad',
    18: 'Ix Research Center',
    19: 'Atreides Palace',
    20: 'Harkonnen Palace',
    21: 'Ordos Palace',
    22: 'Emperor’s Palace',
    // SP_OUTPOST: the Harkonnen's, Ordos' and Smugglers' special outposts, as well as their usual ones.
    23: 'Modified Outpost',
};
const UNITS: Record<number, string> = {
    0: 'Light Infantry',
    1: 'Trooper',
    2: 'Engineer',
    4: 'Sardaukar',
    5: 'Trike',
    6: 'Raider',
    7: 'Quad',
    8: 'Harvester',
    9: 'Combat Tank',
    10: 'MCV',
    11: 'Missile Tank',
    12: 'Deviator',
    13: 'Siege Tank',
    14: 'Sonic Tank',
    15: 'Devastator',
    3: 'Thumper Infantry',
    16: 'Carryall',
    17: 'Ornithopter',
    18: 'Fremen',
    19: 'Fremen',
    20: 'Saboteur',
    21: 'Death Hand Missile',
    22: 'Sandworm',
    23: 'Frigate',
};

/** What the shipped TILEDATA.BIN places for each number, a side at a time: [number, building or unit, its number]. */
// prettier-ignore
const SHIPPED: [number, 'b' | 'u', number][][] = [
    // Atreides
    [
        [4, 'b', 6], [5, 'b', 3], [8, 'b', 0], [11, 'b', 4], [14, 'b', 7], [17, 'b', 9], [63, 'b', 13], [69, 'b', 14], [72, 'b', 15], [75, 'b', 17], [78, 'b', 8], [120, 'b', 11], [123, 'b', 10], [126, 'b', 18], [129, 'b', 16], [132, 'b', 19],
        [180, 'u', 0], [181, 'u', 1], [182, 'u', 18], [183, 'u', 4], [184, 'u', 2], [185, 'u', 8], [186, 'u', 10], [187, 'u', 5], [188, 'u', 7], [189, 'u', 9], [190, 'u', 11], [191, 'u', 13], [192, 'u', 16], [194, 'u', 14],
    ],
    // Harkonnen
    [
        [204, 'b', 6], [205, 'b', 3], [208, 'b', 0], [211, 'b', 4], [214, 'b', 7], [217, 'b', 9], [218, 'b', 23], [263, 'b', 13], [269, 'b', 14], [272, 'b', 15], [275, 'b', 17], [278, 'b', 8], [320, 'b', 12], [323, 'b', 10], [326, 'b', 18], [329, 'b', 16], [332, 'b', 20],
        [360, 'u', 0], [361, 'u', 1], [362, 'u', 18], [363, 'u', 4], [364, 'u', 2], [365, 'u', 8], [366, 'u', 10], [367, 'u', 5], [368, 'u', 7], [369, 'u', 9], [370, 'u', 11], [371, 'u', 13], [372, 'u', 16], [374, 'u', 15],
    ],
    // Ordos
    [
        [404, 'b', 6], [405, 'b', 3], [408, 'b', 0], [411, 'b', 4], [414, 'b', 7], [417, 'b', 9], [418, 'b', 23], [463, 'b', 13], [469, 'b', 14], [472, 'b', 15], [475, 'b', 17], [478, 'b', 8], [520, 'b', 12], [523, 'b', 10], [526, 'b', 18], [529, 'b', 16], [532, 'b', 21],
        [560, 'u', 0], [561, 'u', 1], [562, 'u', 20], [563, 'u', 4], [564, 'u', 2], [565, 'u', 8], [566, 'u', 10], [567, 'u', 6], [568, 'u', 7], [569, 'u', 9], [570, 'u', 11], [571, 'u', 13], [572, 'u', 16], [574, 'u', 12],
    ],
    // Emperor
    [
        [580, 'b', 6], [581, 'b', 3], [582, 'b', 0], [583, 'b', 4], [584, 'b', 7], [585, 'b', 9], [587, 'b', 13], [588, 'b', 22], [589, 'b', 14], [590, 'b', 15], [591, 'b', 17], [592, 'b', 8], [593, 'b', 12], [594, 'b', 10], [595, 'b', 18], [596, 'b', 16], [597, 'b', 5],
        [598, 'u', 0], [599, 'u', 1], [600, 'u', 4], [601, 'u', 19], [602, 'u', 2], [603, 'u', 8], [604, 'u', 10], [605, 'u', 5], [606, 'u', 7], [607, 'u', 9], [608, 'u', 11], [609, 'u', 13], [610, 'u', 16],
    ],
    // Fremen
    [
        [620, 'b', 6], [621, 'b', 3], [622, 'b', 0], [623, 'b', 4], [624, 'b', 7], [625, 'b', 9], [627, 'b', 13], [628, 'b', 22], [629, 'b', 14], [630, 'b', 15], [631, 'b', 17], [632, 'b', 8], [633, 'b', 11], [634, 'b', 10], [635, 'b', 18], [636, 'b', 16], [637, 'b', 5],
        [638, 'u', 0], [639, 'u', 1], [640, 'u', 18], [641, 'u', 19], [642, 'u', 2], [643, 'u', 8], [644, 'u', 10], [645, 'u', 5], [646, 'u', 7], [647, 'u', 9], [648, 'u', 11], [649, 'u', 13], [650, 'u', 16], [652, 'u', 14],
    ],
    // Smugglers
    [
        [660, 'b', 6], [661, 'b', 3], [662, 'b', 0], [663, 'b', 4], [664, 'b', 7], [665, 'b', 9], [666, 'b', 23], [667, 'b', 13], [668, 'b', 14], [669, 'b', 15], [670, 'b', 17], [671, 'b', 8], [672, 'b', 12], [673, 'b', 10], [674, 'b', 18], [675, 'b', 16], [676, 'b', 21],
        [677, 'u', 0], [678, 'u', 1], [679, 'u', 20], [680, 'u', 2], [681, 'u', 8], [682, 'u', 10], [683, 'u', 5], [684, 'u', 7], [685, 'u', 9], [686, 'u', 11], [687, 'u', 13], [688, 'u', 16],
    ],
    // Mercenaries
    [
        [700, 'b', 6], [701, 'b', 3], [702, 'b', 0], [703, 'b', 4], [704, 'b', 7], [705, 'b', 9], [707, 'b', 13], [708, 'b', 14], [709, 'b', 15], [710, 'b', 17], [711, 'b', 8], [712, 'b', 12], [713, 'b', 10], [714, 'b', 18], [715, 'b', 16], [716, 'b', 21],
        [717, 'u', 0], [718, 'u', 1], [719, 'u', 20], [720, 'u', 2], [721, 'u', 8], [722, 'u', 10], [723, 'u', 5], [724, 'u', 7], [725, 'u', 9], [726, 'u', 11], [727, 'u', 13], [728, 'u', 16],
    ],
    // The sandworms
    [[20, 'u', 22]],
];

/** How many times each spice bloom bursts, as D2kEditor's misc_objects.ini has them. */
const BLOOMS: Record<number, string> = { 41: '5 times', 42: '10 times', 43: '25 times', 44: '50 times', 45: 'without end' };

/** What a special number places: spice, a start, a bloom, a building or unit of a side, a misc object or an explosion. */
type Special =
    | { kind: 'thin' | 'thick' | 'start' }
    | { kind: 'bloom'; times: string }
    | { kind: 'object'; building: boolean; number: number; side: number; template?: boolean; stealth?: boolean }
    | { kind: 'misc'; number: number }
    | { kind: 'explosion'; number: number; side: number }
    | { kind: 'nothing' };

/** Names from Templates.bin, when it's among the files in use. */
type Templates = TemplateNames | null;

function objectKind(o: { building: boolean; number: number; side: number; template?: boolean; stealth?: boolean }, t: Templates): string {
    // The community patch names a template, not a group: its name is in Templates.bin.
    const name = o.template
        ? (o.building ? t?.buildings : t?.units)?.[o.number]
            ? titleCase((o.building ? t!.buildings : t!.units)[o.number])
            : `${o.building ? 'building' : 'unit'} template ${o.number}`
        : ((o.building ? BUILDINGS : UNITS)[o.number] ?? (t && titleCase((o.building ? t.buildingGroups : t.unitGroups)[o.number] ?? ''))) || `${o.building ? 'building' : 'unit'} group ${o.number}`;
    return `${name}${o.stealth ? ', stealthed' : ''}`;
}

function objectName(o: { building: boolean; number: number; side: number; template?: boolean; stealth?: boolean }, t: Templates): string {
    const kind = objectKind(o, t);
    return o.side === 7 ? kind : `${SIDES[o.side] ?? `side ${o.side}`} ${kind}`;
}

/**
 * What a special number places. Those built into the game first (spice, starts, blooms); then, from 0x1000 up, the
 * community patch's numbers, which say what they place themselves (0x8000 a misc object; 0x4000 a unit, its template in
 * the low 6 bits and its side in the 3 above, 0x1000 making it stealthed; 0x2000 a building, its template in the low 7
 * and its side above; 0x1000 an explosion); the rest TILEDATA.BIN's (the one in use, or the shipped one's): a 16-bit
 * index, a side, and its kind (0 a unit group, 128 a building group, 1 a misc object, 2 an explosion, 255 nothing).
 */
function specials(tileData: Uint8Array | null): (n: number) => Special {
    const shipped = new Map<number, Special>();
    SHIPPED.forEach((list, side) => list.forEach(([n, kind, number]) => shipped.set(n, { kind: 'object', building: kind === 'b', number, side })));
    return (n) => {
        if (n === 1) return { kind: 'thin' };
        if (n === 2) return { kind: 'thick' };
        if (n === 23) return { kind: 'start' };
        if (BLOOMS[n]) return { kind: 'bloom', times: BLOOMS[n] };
        if (n & 0x8000) return { kind: 'misc', number: n & 0x7fff };
        if (n & 0x4000) return { kind: 'object', building: false, number: n & 63, side: (n >> 6) & 7, template: true, stealth: (n & 0x1000) !== 0 };
        if (n & 0x2000) return { kind: 'object', building: true, number: n & 127, side: (n >> 7) & 7, template: true };
        if (n & 0x1000) return { kind: 'explosion', number: n & 127, side: (n >> 7) & 7 };
        if (!tileData) return shipped.get(n) ?? { kind: 'nothing' };
        if (n * 4 + 4 > tileData.length) return { kind: 'nothing' };
        const index = tileData[n * 4] | (tileData[n * 4 + 1] << 8);
        const [side, type] = [tileData[n * 4 + 2], tileData[n * 4 + 3]];
        if (type === 0 || type === 128) return { kind: 'object', building: type === 128, number: index, side };
        if (type === 1) return { kind: 'misc', number: index };
        if (type === 2) return { kind: 'explosion', number: index, side };
        return { kind: 'nothing' };
    };
}

const describe = (s: Special, t: Templates): string =>
    s.kind === 'thin'
        ? 'thin spice'
        : s.kind === 'thick'
          ? 'thick spice'
          : s.kind === 'start'
            ? 'where a player starts'
            : s.kind === 'bloom'
              ? `a spice bloom, bursting ${s.times}`
              : s.kind === 'object'
                ? objectName(s, t)
                : s.kind === 'misc'
                  ? `misc object ${s.number}`
                  : s.kind === 'explosion'
                    ? `explosion ${s.number}${t?.explosions[s.number] ? ` (${t.explosions[s.number]})` : ''}`
                    : '';

/** The tile set a mission names, when it's laid out as the game's are and the name is one. */
function missionTileSet(mission: Uint8Array): string | null {
    if (mission.length !== MISSION_LENGTH) return null;
    const bytes = mission.subarray(MISSION_TILE_SET, MISSION_TILE_SET + 200);
    const end = bytes.indexOf(0);
    const name = String.fromCharCode(...bytes.subarray(0, end < 0 ? 200 : end));
    return /^BLOX\w{1,8}$/i.test(name) ? name.toUpperCase() : null;
}

const parser: FormatParser = {
    parse(data, context) {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        if (data.length < 8) throw new Error('This isn’t a Dune 2000 map: it’s too short to hold a size and a cell.');
        const [width, height] = [view.getUint16(0, true), view.getUint16(2, true)];
        if (!width || !height || data.length !== 4 + width * height * 4)
            throw new Error(
                `This isn’t a Dune 2000 map: it says it’s ${width} × ${height} cells, which would take ${(4 + width * height * 4).toLocaleString('en-US')} bytes, but it has ${data.length.toLocaleString('en-US')}.`
            );
        const cells = width * height;
        // The tile word: the tile in the low 12 bits. The community patch's maps use the top 4: bit 12 concrete, owned by
        // the side in bits 13 to 15; without it, those bits are how much spice (1 and 2 thin, 3 and up thick).
        const wordAt = (i: number) => view.getUint16(4 + i * 4, true);
        const tileAt = (i: number) => wordAt(i) & 0xfff;
        const specialAt = (i: number) => view.getUint16(6 + i * 4, true);
        const warnings: string[] = [];
        const links: Link[] = [];
        const wanted: string[] = [];
        const stem = (context.name ?? '').replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');

        // TILEDATA.BIN, for what each special number places; the shipped game's table otherwise.
        const tileDataFile = context.find?.('TILEDATA.BIN').find((c) => c.data.length === 4000);
        if (context.find) links.push({ name: 'TILEDATA.BIN', role: 'What each special number places', source: tileDataFile?.source });
        const special = specials(tileDataFile?.data ?? null);
        // Templates.bin, for the names of what the community patch's numbers place (and groups past the shipped game's).
        const templatesFile = context.find?.('TEMPLATES.BIN')[0];
        const templates = templatesFile ? templateNames(templatesFile.data) : null;
        if (templatesFile) links.push({ name: 'TEMPLATES.BIN', role: 'The names of units and buildings', source: templatesFile.source });

        // Each kind of special, counted; and what's past the tile set's tiles.
        const counts = new Map<number, number>();
        let pastTiles = 0;
        let concreteCells = 0;
        let spiceCells = 0;
        for (let i = 0; i < cells; i++) {
            if (tileAt(i) >= TILES) pastTiles++;
            if (wordAt(i) & 0x1000) concreteCells++;
            else if (wordAt(i) >> 13) spiceCells++;
            const s = specialAt(i);
            if (s) counts.set(s, (counts.get(s) ?? 0) + 1);
        }
        if (pastTiles) warnings.push(`${pastTiles.toLocaleString('en-US')} ${pastTiles === 1 ? 'cell uses a tile' : 'cells use tiles'} past the ${TILES} in a tile set.`);
        const total = (kind: Special['kind']) => [...counts].filter(([n]) => special(n).kind === kind).reduce((sum, [, c]) => sum + c, 0);
        const objects = [...counts].filter(([n]) => special(n).kind === 'object');
        const nothing = [...counts].filter(([n]) => special(n).kind === 'nothing').sort((a, b) => a[0] - b[0]);

        // Its name in TEXT.UIB, for a multiplayer map.
        const text = context.find?.('TEXT.UIB')[0];
        const pairs = text ? d2kStrings(text.data, true) : null;
        let title: string | undefined;
        if (pairs) for (let i = 0; i < pairs.length; i += 2) if (pairs[i].text.toUpperCase() === `MAP_${stem.toUpperCase()}`) title = pairs[i + 1].text;

        // The tile set: its mission's, or BLOXBGBS without one.
        const missionFile = context.find?.(`_${stem}.MIS`)[0];
        // Linked only when it's there: multiplayer maps have none, and aren't missing one.
        if (missionFile) links.push({ name: `_${stem}.MIS`, role: 'Its mission, which names its tile set', source: missionFile.source });
        const named = missionFile ? missionTileSet(missionFile.data) : null;
        const tileSetName = named ?? 'BLOXBGBS';
        const tileSetFile = context.find?.(`${tileSetName}.R8`)[0];
        if (context.find) links.push({ name: `${tileSetName}.R8`, role: 'Its tiles', source: tileSetFile?.source });
        const tileFrames = tileSetFile ? r8Frames(tileSetFile.data) : null;
        const tiles = tileFrames?.every((f) => f.width === TILE && f.height === TILE && f.bits === 8) ? tileFrames : null;
        const paletteFile = context.find?.('PALETTE.BIN').find((c) => c.data.length === 768);
        if (context.find) links.push({ name: 'PALETTE.BIN', role: 'The game’s palette', source: paletteFile?.source });
        const palette = paletteFile ? expandPalette(paletteFile.data) : null;
        if (context.find) {
            if (missionFile && !named) wanted.push(`Its mission doesn’t name a tile set as the game’s do; drawn with ${tileSetName}, the multiplayer maps’.`);
            if (!tiles) wanted.push(`Open ${tileSetName}.R8 (in the game’s DATA) as well, to draw it with its tiles.`);
            if (!palette) wanted.push('Open PALETTE.BIN (in DATA\\BIN) as well, for the game’s colors.');
        }

        // The map: each cell's tile, 32 × 32, or (without the tiles, or too big to draw them) a cell a pixel square.
        const scale = tiles && palette && cells * TILE * TILE <= MAX_PIXELS ? TILE : Math.max(1, Math.min(8, Math.floor(Math.sqrt(MAX_PIXELS / cells))));
        const [w, h] = [width * scale, height * scale];
        const sand = palette ? nearest(palette, [196, 152, 96]) : 1;
        const plain = pixelBuffer(w, h, 1, 'The map');
        if (scale === TILE && tiles && palette) {
            for (let i = 0; i < cells; i++) {
                const t = tiles[tileAt(i)];
                if (!t) continue;
                const [x0, y0] = [(i % width) * TILE, Math.floor(i / width) * TILE];
                for (let y = 0; y < TILE; y++) plain.set(tileSetFile!.data.subarray(t.pixelsAt + y * TILE, t.pixelsAt + y * TILE + TILE), (y0 + y) * w + x0);
            }
        } else plain.fill(sand);

        // Over it, what the special numbers place, in colors from the palette (or a few of their own without one).
        const colors = palette ?? new Uint8Array(768);
        if (!palette) colors.set([0, 0, 0, 196, 152, 96, 224, 128, 64, 255, 192, 96, 240, 240, 240, 16, 16, 16, 255, 0, 255, ...SIDE_COLORS.flat()]);
        const pick = (rgb: [number, number, number], fallback: number) => (palette ? nearest(palette, rgb) : fallback);
        const [thin, thick, light, dark, odd] = [pick([224, 128, 64], 2), pick([255, 176, 80], 3), pick([240, 240, 240], 4), pick([16, 16, 16], 5), pick([255, 0, 255], 6)];
        const sideColor = SIDE_COLORS.map((rgb, i) => pick(rgb, 7 + i));
        const over = plain.slice();
        const put = (x: number, y: number, c: number) => {
            if (x >= 0 && y >= 0 && x < w && y < h) over[y * w + x] = c;
        };
        let starts = 0;
        for (let i = 0; i < cells; i++) {
            const [x0, y0] = [(i % width) * scale, Math.floor(i / width) * scale];
            const word = wordAt(i);
            if (word & 0x1000) {
                // The patch's concrete: diagonal lines in its owner's color.
                for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) if ((x + y) % 4 === 0) put(x0 + x, y0 + y, sideColor[word >> 13] ?? odd);
            } else if (word >> 13) {
                const color = word >> 13 >= 3 ? thick : thin;
                for (let y = 0; y < scale; y += 2) for (let x = (y / 2) % 2; x < scale; x += 2) put(x0 + x, y0 + y, color);
            }
            const n = specialAt(i);
            if (!n) continue;
            const s = special(n);
            if (s.kind === 'thin' || s.kind === 'thick') {
                // Spice as dots: thin every other pixel of every other row, thick every other pixel of every row.
                const step = s.kind === 'thin' ? 2 : 1;
                for (let y = 0; y < scale; y += step) for (let x = (y / step) % 2; x < scale; x += 2) put(x0 + x, y0 + y, s.kind === 'thin' ? thin : thick);
                if (scale < 4) for (let k = 0; k < scale * scale; k++) put(x0 + (k % scale), y0 + Math.floor(k / scale), s.kind === 'thin' ? thin : thick);
            } else if (s.kind === 'start') {
                // A dark disc in a light ring, three cells across, its number big enough to read on the whole map.
                starts++;
                const radius = scale * 1.5;
                const [cx, cy] = [x0 + scale / 2, y0 + scale / 2];
                for (let y = Math.floor(cy - radius); y < cy + radius; y++)
                    for (let x = Math.floor(cx - radius); x < cx + radius; x++) {
                        const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
                        if (r <= radius) put(x, y, r > radius - Math.max(1, scale / 6) ? light : dark);
                    }
                const big = Math.max(1, Math.floor(scale / 5));
                const label = String(starts);
                drawLabel(over, w, h, label, Math.round(cx - ((label.length * 4 - 1) * big) / 2), Math.round(cy - 2.5 * big), light, dark, big);
            } else if (s.kind === 'bloom') {
                // A ring.
                for (let y = 0; y < scale; y++)
                    for (let x = 0; x < scale; x++) {
                        const r = Math.hypot(x + 0.5 - scale / 2, y + 0.5 - scale / 2);
                        if (r <= scale / 2 && r > scale / 2 - Math.max(1, scale / 8)) put(x0 + x, y0 + y, thick);
                    }
            } else if (s.kind === 'object') {
                // A building a square, a unit a smaller one, in its side's color, edged dark.
                const inset = Math.floor(scale * (s.building ? 0.1 : 0.3));
                for (let y = inset; y < scale - inset; y++)
                    for (let x = inset; x < scale - inset; x++)
                        put(x0 + x, y0 + y, y === inset || x === inset || y === scale - inset - 1 || x === scale - inset - 1 ? dark : (sideColor[s.side] ?? odd));
            } else if (s.kind === 'misc' || s.kind === 'explosion') {
                // A diamond: light for a misc object, spice-colored for an explosion.
                for (let y = 0; y < scale; y++)
                    for (let x = 0; x < scale; x++) if (Math.abs(x + 0.5 - scale / 2) + Math.abs(y + 0.5 - scale / 2) <= scale / 3) put(x0 + x, y0 + y, s.kind === 'misc' ? light : thick);
            } else {
                // What places nothing: outlined, so it can be found.
                for (let k = 0; k < scale; k++)
                    for (const [x, y] of [
                        [k, 0],
                        [k, scale - 1],
                        [0, k],
                        [scale - 1, k],
                    ])
                        put(x0 + x, y0 + y, odd);
            }
        }

        const legend: { label: string; index: number }[] = [];
        const cellCount = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'cell' : 'cells'}`;
        if (total('thin')) legend.push({ label: `Thin spice (${cellCount(total('thin'))})`, index: thin });
        if (total('thick')) legend.push({ label: `Thick spice (${cellCount(total('thick'))})`, index: thick });
        if (starts) legend.push({ label: `Where players start, numbered in the map’s order (${starts})`, index: light });
        if (total('bloom')) legend.push({ label: `Spice blooms (${total('bloom')})`, index: thick });
        if (total('misc')) legend.push({ label: `Misc objects (${total('misc')}), the community patch’s crates and mines`, index: light });
        if (total('explosion')) legend.push({ label: `Explosions (${total('explosion')})`, index: thick });
        if (spiceCells) legend.push({ label: `Spice in the tile word, the community patch’s (${cellCount(spiceCells)})`, index: thin });
        if (concreteCells) legend.push({ label: `Concrete in the tile word, the community patch’s (${cellCount(concreteCells)}): lines in its owner’s color`, index: light });
        const bySide = new Map<number, Map<string, number>>();
        for (const [n, c] of objects) {
            const s = special(n) as Extract<Special, { kind: 'object' }>;
            const names = bySide.get(s.side) ?? new Map<string, number>();
            const name = objectKind(s, templates);
            names.set(name, (names.get(name) ?? 0) + c);
            bySide.set(s.side, names);
        }
        for (const [side, names] of [...bySide].sort((a, b) => a[0] - b[0]))
            legend.push({
                label:
                    side === 7
                        ? `Sandworms (${[...names.values()].reduce((sum, c) => sum + c, 0).toLocaleString('en-US')})`
                        : `${SIDES[side] ?? `Side ${side}`}: ${[...names].map(([name, c]) => (c > 1 ? `${c.toLocaleString('en-US')} × ${name}` : name)).join(', ')}`,
                index: sideColor[side] ?? odd,
            });
        if (nothing.length) legend.push({ label: `Special numbers that place nothing: ${nothing.map(([n, c]) => `${n} (${c.toLocaleString('en-US')})`).join(', ')}`, index: odd });

        const image = (pixels: Uint8Array): IndexedImage => ({ width: w, height: h, pixels });
        const preview: Preview = {
            kind: 'images',
            frames: [image(over)],
            palette: colors,
            ...(legend.length ? { toggle: { label: 'Spice, starts and what’s placed', legend, off: () => [image(plain)] } } : {}),
        };

        // Each row of cells, each cell, and its tile and number: as far down as the map's size allows.
        const r = new FieldReader(data, 0);
        r.u16('Width', 'map_width', { show: (v) => `${count(v)} cells`, note: 'How many cells across the map is. A cell is 32 pixels each way.' });
        r.u16('Height', 'map_height', { show: (v) => `${count(v)} cells`, note: 'How many cells down the map is.' });
        const patched = (word: number) => (word & 0x1000 ? `, concrete (${SIDES[word >> 13]}’s)` : word >> 13 ? `, spice ${word >> 13} (${word >> 13 >= 3 ? 'thick' : 'thin'})` : '');
        const cell = (x: number, y: number) => {
            const i = y * width + x;
            const [word, number] = [wordAt(i), specialAt(i)];
            const what = number ? describe(special(number), templates) || `special ${number}: places nothing` : '';
            const said = `tile ${tileAt(i)}${patched(word)}${what ? `, ${what}` : ''}`;
            if (cells > MOST_SPLIT) {
                r.push(field(`(${x}, ${y})`, r.at, 4, said, 'A tile, then a special number: 16 bits each.', 'TMapTile'));
                r.at += 4;
                return;
            }
            r.group(
                `(${x}, ${y})`,
                'TMapTile',
                () => {
                    if (word >> 12)
                        r.bits(
                            'Tile',
                            'tile',
                            2,
                            [
                                [0, 12, 'Tile', undefined, 'Bits 0 to 11: which picture of the tile set is drawn here, counted from 0.'],
                                [12, 1, 'Concrete', undefined, 'Bit 12: the cell has concrete on it. The community patch’s: the game’s own maps leave it 0.'],
                                word & 0x1000
                                    ? [13, 3, 'Concrete’s side', undefined, 'Bits 13 to 15: whose concrete it is. The community patch’s.', Object.fromEntries(SIDES.entries())]
                                    : [13, 3, 'Spice', undefined, 'Bits 13 to 15: how much spice is on the cell: 1 or 2 is thin, 3 and up thick. The community patch’s.'],
                            ],
                            'The cell’s picture, and what the community patch keeps in the bits above it.',
                            () => `${count(tileAt(i))}${patched(word)}`
                        );
                    else r.u16('Tile', 'tile', { note: 'Which picture of the tile set is drawn here, counted from 0.' });
                    r.u16('Special', 'special', {
                        show: (v) => (what ? `${sentence(what.replace(/^special \d+: /, ''))} (${v})` : 'Nothing'),
                        note: 'What the game puts here when the map starts. TILEDATA.BIN says what most numbers place; spice, starts and spice blooms are built into the game.',
                    });
                    return said;
                },
                'One cell: its picture, and what’s on it when the map starts.'
            );
        };
        for (let y = 0; y < height; y++) {
            if (r.fields.length > MOST_ROWS) {
                r.bytes('More rows', undefined, data.length - r.at, `${count(height - y)} more rows, not listed one by one here. They’re laid out the same way.`);
                break;
            }
            const about = `Row ${y}, from the top: its cells from left to right.`;
            if (cells > MOST_CELLS) {
                r.push(field(`Row ${y}`, r.at, width * 4, `${count(width)} cells`, `${about} The map is too big to list them here.`));
                r.at += width * 4;
                continue;
            }
            r.group(
                `Row ${y}`,
                undefined,
                () => {
                    for (let x = 0; x < width; x++) cell(x, y);
                    return `${count(width)} cells`;
                },
                about
            );
        }

        const placed = (building: boolean) => objects.filter(([n]) => (special(n) as Extract<Special, { kind: 'object' }>).building === building).reduce((sum, [, c]) => sum + c, 0);
        const [buildings, units] = [placed(true), placed(false)];
        const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
        return {
            title: 'Map (Dune 2000)',
            summary: [
                ...(title ? [['Name', title] as [string, string]] : []),
                ['Size', `${width} × ${height} cells`],
                [
                    'Tile set',
                    named
                        ? `${tileSetName}, as its mission names`
                        : missionFile
                          ? `${tileSetName}: its mission names none`
                          : title
                            ? `${tileSetName}, as multiplayer maps use`
                            : `${tileSetName}, as maps without a mission use (_${stem}.MIS isn’t among the files in use)`,
                ],
                ['Spice', total('thin') + total('thick') ? `${plural(total('thin'), 'cell', 'cells')} thin, ${total('thick').toLocaleString('en-US')} thick` : 'none'],
                ...(concreteCells + spiceCells
                    ? [
                          [
                              'The community patch’s',
                              `${[concreteCells ? `${plural(concreteCells, 'cell', 'cells')} of concrete` : '', spiceCells ? `${plural(spiceCells, 'cell', 'cells')} of spice` : ''].filter(Boolean).join(', ')} in the tile word: the original game reads those bits as part of the tile`,
                          ] as [string, string],
                      ]
                    : []),
                ...(starts ? [['Players start', `at ${plural(starts, 'place', 'places')}`] as [string, string]] : []),
                ...(buildings + units
                    ? [
                          [
                              'Placed',
                              `${[buildings ? plural(buildings, 'building', 'buildings') : '', units ? plural(units, 'unit', 'units') : ''].filter(Boolean).join(', ')}${tileDataFile ? '' : ' (as the shipped TILEDATA.BIN has them)'}`,
                          ] as [string, string],
                      ]
                    : []),
            ],
            fields: r.fields,
            preview,
            links,
            wanted: wanted.join(' ') || undefined,
            warnings,
        };
    },
};

export default parser;
