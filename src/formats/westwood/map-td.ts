import { field } from '../../core/bytes';
import { FieldReader, plural } from '../../core/field-reader';
import type { FormatParser } from '../../core/types';
import { Ini } from '../ini-sections';
import { Links } from '../links';
import { missionPreviews, tdMission, TD_SIZE } from './map';
import { TD_TEMPLATES, tdTileCount } from './templates';

/**
 * TD map terrain (.bin, next to the mission's .ini): 64 × 64 cells, row by
 * row, two bytes each: the template, then which of its tiles. 0xFF is clear
 * ground. The INI says which part of the grid is playable, the theater, and
 * where the Tiberium, walls and trees are; it's used when the user has opened
 * the archive it's in.
 *
 * A cell naming a tile its template doesn't have is said, and drawn as clear
 * ground, as OpenRA's importer does (its ReplaceInvalidTerrainTiles). One map
 * the game ships has three: SCB07EC.BIN, where the text "0,,Mar" is written over
 * cells outside the playable area. A tile is checked against the template's own
 * file when the map is drawn from one: a mission can bring its own, as SCB22EA
 * on the second console CD does with a P04.DES of two tiles (see map.ts).
 *
 * The fields' terms are the names of a cell's own in the game (TType and TIcon,
 * CELL.H, in the source EA released for the Remastered Collection).
 */

/**
 * How many tiles a template has: as many as its file has, when the map was drawn from one (a mission can bring its own,
 * as SCB22EA does), or else as many as TD's own templates do.
 */
type TileCount = (id: number) => number | null;

/** The cells that name a template TD doesn't have, or a tile their template doesn't have. */
function badCells(data: Uint8Array, tileCount: TileCount): number[] {
    const bad: number[] = [];
    for (let cell = 0; cell < TD_SIZE * TD_SIZE; cell++) {
        const id = data[cell * 2];
        if (id === 0xff) continue;
        const count = tileCount(id);
        if (count === null || data[cell * 2 + 1] >= count) bad.push(cell);
    }
    return bad;
}

/** A cell's template and tile, as a person reads them. */
function describe(id: number, tile: number, tileCount: TileCount): string {
    const count = tileCount(id);
    const name = TD_TEMPLATES[id]?.name ?? `Template ${id}`;
    if (count === null) return `${name} (not a template TD has), tile ${tile}`;
    return tile >= count ? `${name}, tile ${tile}: not one of its ${count} tiles` : `${name}, tile ${tile}`;
}

/** What's wrong with the bad cells, where they are, and what their bytes say when they read as text. */
function badCellWarning(data: Uint8Array, bad: number[], area: { x: number; y: number; width: number; height: number } | undefined, tileCount: TileCount): string | null {
    if (!bad.length) return null;
    const at = (cell: number) => `(${cell % TD_SIZE}, ${Math.floor(cell / TD_SIZE)})`;
    const listed = bad.slice(0, 6).map((cell) => `${at(cell)} ${describe(data[cell * 2], data[cell * 2 + 1], tileCount)}`);
    const more = bad.length > listed.length ? `, and ${(bad.length - listed.length).toLocaleString('en-US')} more` : '';
    const inside = area
        ? bad.filter((cell) => {
              const [x, y] = [cell % TD_SIZE, Math.floor(cell / TD_SIZE)];
              return x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height;
          }).length
        : null;
    const where =
        inside === null
            ? ''
            : inside === 0
              ? ' All are outside the playable area, so the game never shows them.'
              : inside === bad.length
                ? ' All are inside the playable area.'
                : ` ${inside.toLocaleString('en-US')} are inside the playable area.`;
    // Stray bytes are often text from somewhere else (an editor's buffer): when the cells run on and read as text, say what it says.
    const run = bad.every((cell, i) => i === 0 || cell === bad[i - 1] + 1);
    const bytes = run ? data.subarray(bad[0] * 2, bad[bad.length - 1] * 2 + 2) : null;
    const text = bytes && bytes.length <= 64 && bytes.every((b) => b >= 0x20 && b < 0x7f) ? ` Their bytes read as the text "${new TextDecoder('latin1').decode(bytes)}".` : '';
    const count = bad.length === 1 ? 'A cell names' : `${bad.length.toLocaleString('en-US')} cells name`;
    return `${count} a tile its template doesn't have: ${listed.join('; ')}${more}.${where}${text} They're drawn as clear ground.`;
}
const parser: FormatParser = {
    parse(data, context) {
        if (data.length !== TD_SIZE * TD_SIZE * 2) throw new Error(`A TD map is ${TD_SIZE * TD_SIZE * 2} bytes; this is ${data.length}.`);
        const iniName = context.name ? `${context.name.replace(/\.[^.]+$/, '')}.ini` : null;
        // RA has missions of the same names; TD's are the ones without a packed map.
        const links = new Links();
        const found = iniName ? context.find?.(iniName).find((c) => ((ini) => !ini.section('MapPack') && ini.section('Map'))(Ini.of(c.data))) : undefined;
        const companion = found ? Ini.of(found.data) : undefined;
        if (found) links.use(iniName!, found, 'Mission (playable area, theater, Tiberium, trees)');
        else if (iniName) links.miss(iniName, 'Mission (next to this file)');
        const mission = tdMission(data, companion ?? null);
        const map = missionPreviews(mission, companion ? context.find : undefined, links);
        const used = new Set(Array.from(mission.templates).filter((t) => t !== 0xff));
        const tileCount: TileCount = (id) => map.tileCounts?.get(id) ?? tdTileCount(id);
        const bad = badCells(data, tileCount);
        const badWarning = badCellWarning(data, bad, mission.area, tileCount);

        return {
            title: 'Map terrain (TD)',
            summary: [['Templates used', String(used.size)], ...map.summary],
            fields: Array.from({ length: TD_SIZE }, (_, y) => ({
                ...field(
                    `Row ${y}`,
                    y * TD_SIZE * 2,
                    TD_SIZE * 2,
                    plural(TD_SIZE, 'cell'),
                    `One row of the map, from left to right.${mission.area && (y < mission.area.y || y >= mission.area.y + mission.area.height) ? ' It’s outside the part that’s played on.' : ''}`
                ),
                children: Array.from({ length: TD_SIZE }, (_, x) => {
                    const at = (y * TD_SIZE + x) * 2;
                    const id = data[at];
                    const r = new FieldReader(data, at);
                    r.u8('Template', 'TType', {
                        show: (v) => (v === 0xff ? 'None: clear ground' : `${v} (${TD_TEMPLATES[v]?.name ?? 'not one TD has'})`),
                        note: 'Which picture of land this cell is part of, by its number in the game’s list. 255 is clear ground.',
                    });
                    r.u8('Tile', 'TIcon', { note: id === 0xff ? 'Not used on clear ground.' : 'Which square of that picture, counted from the top left, row by row.' });
                    return { ...field(`Cell ${x}, ${y}`, at, 2, id === 0xff ? 'Clear' : describe(id, data[at + 1], tileCount), 'One square of the map: the land on it.'), children: r.fields };
                }),
            })),
            preview: map.items.length === 1 ? map.items[0].preview : { kind: 'stack', items: map.items },
            wanted: companion
                ? map.wanted
                : `${iniName ? iniName.toUpperCase() : "The mission's INI"} says which part of the map is playable, its theater, and where the Tiberium and trees are. Open the archive it's in to see them here.`,
            links: links.list,
            warnings: badWarning ? [badWarning, ...map.warnings] : map.warnings,
        };
    },
};

export default parser;
