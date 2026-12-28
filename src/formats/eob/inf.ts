import { bytesLabel } from '../../core/bytes';
import type { FormatParser, Preview, TableRow } from '../../core/types';
import { CELLS, cellName, direction, nameAt } from './common';
import { INF_MONSTER, INF_MONSTERS, INF_TRIGGER, infLayout } from './sniff';
import { clickName, infFields, passWords, wallKind, whenItRuns } from './inf-fields';
import { monsterName } from './monsters';

/**
 * An Eye of the Beholder level (LEVEL1.INF to LEVEL12.INF; .DRO and .ELO, unpacked, in the Spanish and German
 * versions): the files it's made of, its doors, the monsters it starts with, what each number in its maze is (a wall,
 * a door, stairs, with which decoration), its script, and which cells run the script when something happens on them.
 * The game packs it as a CPS picture is packed; this is what's inside.
 *
 * The header and the walls' and decorations' commands as the ModdingWiki has them
 * (https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_Maze_Information_Format); what each part does in the game,
 * the timers, and the list of cells that run the script (5 bytes each in the PC version, where the wiki's Amiga dump has
 * 6) as ScummVM reads them (engines/kyra/engine/scene_eob.cpp and sprites_eob.cpp, GPL 3; facts only). Checked against
 * all 12 of the game's levels. The script is split where each cell's part starts, with its messages picked out; its
 * commands are shown as bytes, not one by one.
 *
 * A cell always runs its script when a wall there that does something is clicked, and cell 0's is run by the level's
 * timer too, whatever their bits say (EoBInfProcessor::run in script_eob.cpp).
 */

const parser: FormatParser = {
    parse(data) {
        const layout = infLayout(data);
        if (!layout) throw new Error('This isn’t an Eye of the Beholder level (INF), unpacked: its header, monsters, wall commands and list of cells that run its script don’t add up to the file.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const u16 = (at: number) => view.getUint16(at, true);
        const warnings: string[] = [];
        const [maze, walls] = [nameAt(data, 2, 12)!, nameAt(data, 14, 12)!];

        // The monsters it starts with: a slot whose cell is 0 is empty.
        const monsterRows: TableRow[] = [];
        for (let i = 0; i < INF_MONSTERS; i++) {
            const at = layout.monstersAt + i * INF_MONSTER;
            const cell = u16(at + 2);
            if (!cell) continue;
            if (cell >= CELLS) warnings.push(`Monster slot ${i + 1} is at cell ${cell}, outside the level’s 1,024.`);
            const [slot, place, facing, type, picture] = [data[at], data[at + 4], data[at + 5], data[at + 6], data[at + 7]];
            const [random, carried] = [u16(at + 10), u16(at + 12)];
            monsterRows.push({
                group: 'Monster',
                cells: {
                    slot: String(slot),
                    cell: cellName(cell),
                    place: String(place),
                    facing: direction(facing),
                    type: monsterName(type),
                    picture: String(picture),
                    random: String(random),
                    carried: String(carried),
                },
            });
        }

        // What each maze number is.
        const wallRows: TableRow[] = [];
        for (const { at, code } of layout.commands) {
            if (code !== 0xfb) continue;
            const [index, kind, decoration, click, flags] = [data[at + 1], data[at + 2], data[at + 3], data[at + 4], data[at + 5]];
            wallRows.push({
                group: 'Wall',
                cells: {
                    number: String(index),
                    kind: wallKind(kind),
                    decoration: decoration === 0xff ? '' : String(decoration),
                    click: clickName(click),
                    passes: passWords(flags),
                },
            });
        }

        // The cells that run the script, and what makes them.
        const triggerRows: TableRow[] = [];
        const seen = new Map<number, number>();
        for (let i = 0; i < layout.triggers; i++) {
            const at = layout.triggersAt + 2 + i * INF_TRIGGER;
            const [cell, events, start] = [u16(at), data[at + 2], u16(at + 3)];
            if (cell >= CELLS) warnings.push(`Cell ${cell}, listed to run the script, is outside the level’s 1,024.`);
            if (start < layout.scriptAt || start >= layout.triggersAt)
                warnings.push(
                    `The script for cell ${cellName(cell)} is said to start at ${start.toLocaleString('en-US')}, outside the script (${layout.scriptAt.toLocaleString('en-US')} to ${layout.triggersAt.toLocaleString('en-US')}): the game would run whatever is there.`
                );
            seen.set(cell, (seen.get(cell) ?? 0) + 1);
            triggerRows.push({ group: 'Cell', cells: { cell: cellName(cell), when: whenItRuns(cell, events), at: start.toLocaleString('en-US') } });
        }
        const twice = [...seen].filter(([, n]) => n > 1).length;
        if (twice) warnings.push(`${twice} cell${twice === 1 ? ' is' : 's are'} listed more than once: the game joins their events, but keeps only the last one’s script.`);

        const preview: Preview = {
            kind: 'stack',
            items: [
                {
                    title: 'Monsters',
                    preview: {
                        kind: 'table',
                        columns: [
                            { key: 'slot', label: 'Slot', numeric: true },
                            { key: 'cell', label: 'Cell' },
                            { key: 'place', label: 'Place', numeric: true },
                            { key: 'facing', label: 'Facing' },
                            { key: 'type', label: 'Kind' },
                            { key: 'picture', label: 'Picture', numeric: true },
                            { key: 'random', label: 'Random item', numeric: true },
                            { key: 'carried', label: 'Carries', numeric: true },
                        ],
                        groups: ['Monster'],
                        rows: monsterRows,
                    },
                },
                {
                    title: 'Maze numbers',
                    preview: {
                        kind: 'table',
                        columns: [
                            { key: 'number', label: 'Number', numeric: true },
                            { key: 'kind', label: 'Wall' },
                            { key: 'decoration', label: 'Decoration', numeric: true },
                            { key: 'click', label: 'When clicked' },
                            { key: 'passes', label: 'Lets through' },
                        ],
                        groups: ['Wall'],
                        rows: wallRows,
                    },
                },
                {
                    title: 'Cells that run the script',
                    preview: {
                        kind: 'table',
                        columns: [
                            { key: 'cell', label: 'Cell' },
                            { key: 'when', label: 'When' },
                            { key: 'at', label: 'Script at', numeric: true },
                        ],
                        groups: ['Cell'],
                        rows: triggerRows,
                    },
                },
            ],
        };

        return {
            title: 'Level (Eye of the Beholder INF)',
            summary: [
                ['Maze', maze],
                ['Walls', walls],
                ['Monsters', `${monsterRows.length}`],
                ['Script', bytesLabel(layout.triggersAt - layout.scriptAt)],
                ['Cells that run it', layout.triggers.toLocaleString('en-US')],
            ],
            fields: infFields(data, layout),
            preview,
            end: data.length,
            warnings,
        };
    },
};

export default parser;
