import { field } from '../../core/bytes';
import type { Field, FormatParser, TableRow } from '../../core/types';
import {
    AT,
    BUILDING_ART_SLOTS,
    BUILDING_SIZE,
    BUILDING_SLOTS,
    EXPLOSION_SIZE,
    EXPLOSION_SLOTS,
    TEMPLATES_SIZE,
    templateNames,
    titleCase,
    UNIT_ART_SLOTS,
    UNIT_SIZE,
    UNIT_SLOTS,
    WEAPON_SIZE,
    WEAPON_SLOTS,
} from './templates-layout';

/**
 * Dune 2000's rules (Templates.bin, in its DATA\BIN, made by Intelligent Games): a template for each unit (256 bytes),
 * building (268), weapon (28) and explosion (8), in tables of 60, 100, 64 and 64 with counts saying how many are used;
 * the art tables saying which frames of DATA.R8 each draws with; and the names, of each template and of the unit and
 * building groups the maps and missions refer to (a group is one kind, whose versions differ by house). 133,140 bytes.
 *
 * As D2kEditor lays it out (_structures.pas, MIT) and OpenD2K names its fields (src/formats/templates.hpp, GPL 3; facts
 * only), with the flags' and behaviors' names as D2kEditor's game_lists.ini has them. The bytes from 171 of a unit's
 * template and 141 of a building's are the community patch's (zero in the original game's file). Checked against
 * Dune 2000's own: 27 units, 62 buildings, 32 weapons and 59 explosions, every reference within its table.
 */

const HOUSES = ['Atreides', 'Harkonnen', 'Ordos', 'Emperor', 'Fremen', 'Smugglers', 'Mercenaries', 'Sandworm'];
const UNIT_BEHAVIORS = [
    'none',
    'Harvester',
    'Carryall',
    'Engineer',
    'Saboteur',
    'Sandworm',
    'MCV',
    'Devastator',
    'Frigate',
    'Ornithopter',
    'Death Hand missile',
    'Sardaukar',
    'Fremen',
    'unused',
    'Thumper',
];
const BUILDING_BEHAVIORS = [
    'none',
    'radar',
    'construction yard',
    'unused',
    'refinery',
    'silo',
    'repair pad',
    'makes units (Light Factory)',
    'makes units (Heavy Factory)',
    'makes units (High Tech Factory)',
    'makes units (Atreides High Tech Factory)',
    'makes units (Barracks)',
    'makes units (unused)',
    'starport',
    'wall',
    'concrete',
    'turret',
    'makes units (Harkonnen Palace)',
    'makes units (Ordos Palace)',
    'makes units (Atreides Palace)',
];
const SPEED_TYPES = ['infantry', 'tracked', 'wheeled', 'flying'];

const houses = (mask: number) => (mask ? HOUSES.filter((_, i) => mask & (1 << i)).join(', ') : 'none');

interface Names {
    units: string[];
    buildings: string[];
    weapons: string[];
    explosions: string[];
    unitGroups: string[];
    buildingGroups: string[];
}

/** One field of a template: offset in it, size, name, how its value reads, and what it means. */
type Member = [at: number, size: 1 | 4, name: string, read: (v: number, n: Names) => string | number, note?: string];

const signed = (size: 1 | 4) => (v: number) => (size === 1 ? (v << 24) >> 24 : v | 0);
const ref = (list: (n: Names) => string[], what: string) => (v: number, n: Names) => {
    const i = (v << 24) >> 24;
    return i < 0 ? 'none' : `${i}: ${n && list(n)[i] !== undefined ? titleCase(list(n)[i]) || '(no name)' : `${what} ${i}`}`;
};
const group32 = (list: (n: Names) => string[]) => (v: number, n: Names) => ((v | 0) < 0 ? 'none' : `${v}: ${titleCase(list(n)[v] ?? '') || `group ${v}`}`);
const num = (v: number) => v;
const yes = (v: number) => (v ? 'yes' : 'no');
const hex = (v: number) => `0x${(v >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;

const UNIT: Member[] = [
    [0, 1, 'Owner houses', houses, 'The houses this version is for.'],
    [1, 1, 'Unit group', ref((n) => n.unitGroups, 'group'), 'The kind of unit it is; maps and missions name units by group.'],
    [2, 1, 'Armor type', num, 'A row of ARMOUR.BIN: how much each warhead hurts it.'],
    [3, 1, 'Turning speed', num],
    [4, 4, 'Hit points', num],
    [8, 4, 'Speed', num],
    [12, 1, 'Main weapon', ref((n) => n.weapons, 'weapon')],
    [13, 1, 'Second weapon', ref((n) => n.weapons, 'weapon')],
    [14, 1, 'Main weapon’s long delay', num],
    [15, 1, 'Barrel turning speed', num],
    [16, 1, 'Sight radius', num, 'In cells.'],
    [17, 1, 'Infantry', yes],
    [18, 1, 'Uses its name', yes],
    [19, 1, 'Padding', num],
    [20, 4, 'Art', signed(4), 'Its entry in the unit art tables below.'],
    [24, 4, 'Barrel art', signed(4)],
    [28, 4, 'Cost', num],
    [32, 4, 'Build speed', num],
    [36, 1, 'Tech level', signed(1)],
    [37, 1, 'Sold at the starport', yes],
    [38, 1, 'Main weapon fires from the barrel', yes],
    [39, 1, 'First needed building’s upgrades', num],
    [40, 4, 'First needed building', group32((n) => n.buildingGroups)],
    [44, 1, 'First needed building’s houses', houses],
    [45, 1, 'Behavior', (v) => UNIT_BEHAVIORS[v] ?? `${v}`],
    [46, 1, 'Unused', num],
    [47, 1, 'Death explosion', ref((n) => n.explosions, 'explosion')],
    [48, 4, 'Second needed building', group32((n) => n.buildingGroups)],
    [52, 1, 'Unused', num],
    [53, 1, 'Crushes infantry', yes],
    [54, 1, 'Health bar size', num],
    [55, 1, 'Main weapon’s shooting offset', signed(1)],
    [56, 4, 'Flags', hex],
];
const UNIT_TAIL: Member[] = [
    [164, 4, 'Voice priority', num],
    [168, 1, 'Muzzle flash', ref((n) => n.explosions, 'explosion')],
    [169, 1, 'Speed type', (v) => SPEED_TYPES[v] ?? `${v}`, 'A column of SPEED.BIN: how fast it goes on each kind of ground.'],
    [170, 1, 'Multiplayer only', yes],
];

const BUILDING: Member[] = [
    [0, 4, 'Hit points', num],
    [4, 1, 'Owner houses', houses],
    [5, 1, 'Armor type', num, 'A row of ARMOUR.BIN.'],
    [6, 1, 'Barrel turning speed', num],
    [7, 1, 'Main weapon’s long delay', num],
    [8, 4, 'Screen shake', num],
    [12, 1, 'Main weapon', ref((n) => n.weapons, 'weapon')],
    [13, 1, 'Second weapon', ref((n) => n.weapons, 'weapon')],
    [14, 1, 'Sight radius', num, 'In cells.'],
    [15, 1, 'Acts like a turret', yes],
    [16, 1, 'Tech level', signed(1)],
    [17, 1, 'Tech level, upgrade 1', signed(1)],
    [18, 1, 'Tech level, upgrade 2', signed(1)],
    [19, 1, 'Tech level, upgrade 3', signed(1)],
    [20, 4, 'Art', signed(4), 'Its entry in the building art tables below.'],
    [24, 4, 'Barrel art', signed(4)],
    [28, 4, 'Cost', num],
    [32, 4, 'Cost, upgrade 1', num],
    [36, 4, 'Cost, upgrade 2', num],
    [40, 4, 'Cost, upgrade 3', num],
    [44, 4, 'Build speed', num],
    [48, 4, 'Build speed, upgrade 1', num],
    [52, 4, 'Build speed, upgrade 2', num],
    [56, 4, 'Build speed, upgrade 3', num],
    [60, 4, 'Power', (v) => ((v | 0) < 0 ? `makes ${-(v | 0)}` : v ? `uses ${v}` : 'none'), 'Below 0, power it makes (the wind trap’s is -200); above, power it uses.'],
    [64, 4, 'First needed building', group32((n) => n.buildingGroups)],
    [68, 1, 'First needed building’s houses', houses],
    [69, 1, 'First needed building’s upgrades', num],
    [70, 1, 'Uses its name', yes],
    [71, 1, 'Padding', num],
    [72, 4, 'Second needed building', group32((n) => n.buildingGroups)],
    [76, 1, 'Second needed building’s houses', houses],
    [77, 1, 'Second needed building’s upgrades', num],
    [78, 1, 'Needs enough power', yes],
    [79, 1, 'Death explosion', ref((n) => n.explosions, 'explosion')],
    [80, 4, 'Cells it covers', (v) => footprint(v), 'A 4 × 4 grid, a bit a cell from the top left.'],
    [84, 4, 'Cells it blocks', (v) => footprint(v)],
    [88, 4, 'Flags', hex],
    [92, 1, 'Behavior', (v) => BUILDING_BEHAVIORS[v] ?? `${v}`],
    [93, 1, 'Sell priority', num],
    [94, 1, 'Unused', num],
    [95, 1, 'Health bar size', num],
    [96, 1, 'Exit 1, x', signed(1)],
    [97, 1, 'Exit 1, y', signed(1)],
    [98, 1, 'Exit 2, x', signed(1)],
    [99, 1, 'Exit 2, y', signed(1)],
];
const BUILDING_TAIL: Member[] = [
    [132, 1, 'Unused', num],
    [133, 1, 'Animation speed', num],
    [134, 1, 'Art height', num],
    [135, 1, 'Art width', num],
    [136, 1, 'Building group', ref((n) => n.buildingGroups, 'group'), 'The kind of building it is; maps and missions name buildings by group.'],
    [137, 1, 'Build-up frames shown', num],
    [138, 1, 'Build-up art', num],
    [139, 1, 'Animation', num],
    [140, 1, 'Muzzle flash', ref((n) => n.explosions, 'explosion')],
];

const WEAPON: Member[] = [
    [0, 4, 'Projectile speed', num],
    [4, 4, 'Damage', num],
    [8, 4, 'Flags', hex],
    [12, 4, 'Firing sound', signed(4), 'An entry of SAMPLES.UIB, or -1.'],
    [16, 1, 'Projectile art', num],
    [17, 1, 'Hit explosion', ref((n) => n.explosions, 'explosion')],
    [18, 1, 'Trail explosion', ref((n) => n.explosions, 'explosion')],
    [19, 1, 'Unknown', num],
    [20, 1, 'Hits aircraft', yes],
    [21, 1, 'Warhead', num, 'A warhead of ARMOUR.BIN: how much it hurts each armor type.'],
    [22, 1, 'Inaccuracy', num],
    [23, 1, 'Behavior', num],
    [24, 4, 'Range', num],
];

const EXPLOSION: Member[] = [
    [0, 1, 'Own index', num],
    [1, 1, 'Muzzle flash pattern', num],
    [2, 1, 'Repeats', num],
    [3, 1, 'Animation delay', num],
    [4, 4, 'Sound', signed(4), 'An entry of SAMPLES.UIB, or -1.'],
];

/** A 4 × 4 footprint, as rows of # and . . */
function footprint(v: number): string {
    const rows: string[] = [];
    for (let y = 0; y < 4; y++) rows.push(Array.from({ length: 4 }, (_, x) => (v & (1 << (y * 4 + x)) ? '#' : '.')).join(''));
    while (rows.length && rows[rows.length - 1] === '....') rows.pop();
    return rows.join(' ') || 'none';
}

const parser: FormatParser = {
    parse(data) {
        const t = templateNames(data);
        if (!t)
            throw new Error(
                `This isn’t Dune 2000’s Templates.bin: it’s ${data.length.toLocaleString('en-US')} bytes (the game’s are ${TEMPLATES_SIZE.toLocaleString('en-US')}), or its counts are past its tables.`
            );
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const value = (at: number, size: 1 | 4) => (size === 1 ? data[at] : view.getUint32(at, true));
        const warnings: string[] = [];
        const names: Names = t;

        const members = (base: number, list: Member[]) => list.map(([at, size, name, read, note]) => field(name, base + at, size, read(value(base + at, size), names), note));

        // Each table: the templates counted, then the slots after them, together.
        const table = (title: string, at: number, slots: number, size: number, count: number, label: (i: number) => string, children: (base: number) => Field[]): Field => {
            const kids: Field[] = [];
            for (let i = 0; i < count; i++) kids.push({ name: label(i), offset: at + i * size, length: size, children: children(at + i * size) });
            if (count < slots) {
                const from = at + count * size;
                const used = data.subarray(from, at + slots * size).some((b) => b);
                kids.push(
                    field(
                        `Slots ${count}–${slots - 1}`,
                        from,
                        (slots - count) * size,
                        'unused',
                        used ? 'Past the count, so the game never reads them, though they hold data.' : 'Past the count, and empty.'
                    )
                );
            }
            return { name: title, offset: at, length: slots * size, value: `${count} of ${slots}`, children: kids };
        };

        const unitFields = (base: number): Field[] => [
            ...members(base, UNIT),
            field('Facing frames', base + 60, 32, 'one byte for each of 32 facings'),
            field('Voices', base + 92, 72, '18 entries of SAMPLES.UIB'),
            ...members(base, UNIT_TAIL),
            field('The community patch’s', base + 171, UNIT_SIZE - 171, '', 'Zero in the original game.'),
        ];
        const buildingFields = (base: number): Field[] => [
            ...members(base, BUILDING),
            field('Facing frames', base + 100, 32, 'one byte for each of 32 facings'),
            ...members(base, BUILDING_TAIL),
            field('The community patch’s', base + 141, BUILDING_SIZE - 141, '', 'Zero in the original game.'),
        ];

        const unitLabel = (i: number) => `Unit ${i} “${titleCase(t.units[i])}”`;
        const buildingLabel = (i: number) => `Building ${i} “${titleCase(t.buildings[i])}”`;
        const nameTable = (title: string, at: number, slots: number, width: number, list: string[]): Field => ({
            name: title,
            offset: at,
            length: slots * width,
            value: `${list.length} named`,
            children: [
                ...list.map((n, i) => field(`${i}`, at + i * width, width, n || '(empty)')),
                ...(list.length < slots ? [field(`${list.length}–${slots - 1}`, at + list.length * width, (slots - list.length) * width, 'unused')] : []),
            ],
        });
        const ints = (title: string, at: number, n: number, note?: string) => field(title, at, n * 4, `${n} numbers`, note);

        const fields: Field[] = [
            table('Units', AT.units, UNIT_SLOTS, UNIT_SIZE, t.counts.units, unitLabel, unitFields),
            table('Buildings', AT.buildings, BUILDING_SLOTS, BUILDING_SIZE, t.counts.buildings, buildingLabel, buildingFields),
            table(
                'Weapons',
                AT.weapons,
                WEAPON_SLOTS,
                WEAPON_SIZE,
                t.counts.weapons,
                (i) => `Weapon ${i} “${titleCase(t.weapons[i])}”`,
                (b) => members(b, WEAPON)
            ),
            table(
                'Explosions',
                AT.explosions,
                EXPLOSION_SLOTS,
                EXPLOSION_SIZE,
                t.counts.explosions,
                (i) => `Explosion ${i} “${t.explosions[i]}”`,
                (b) => members(b, EXPLOSION)
            ),
            ints('Unit art: animation frames', AT.unitArtAnimationFrames, UNIT_ART_SLOTS),
            ints('Unit art: facings', AT.unitArtDirectionFrames, UNIT_ART_SLOTS),
            field('Unit art count', AT.unitArtCount, 4, view.getInt32(AT.unitArtCount, true)),
            field('Unit count', AT.unitCount, 1, t.counts.units),
            field('Animation art count', AT.animationArtCount, 4, view.getInt32(AT.animationArtCount, true)),
            ints('Animation art: frames', AT.animationArtFrames, EXPLOSION_SLOTS),
            field('Explosion count', AT.explosionCount, 1, t.counts.explosions),
            field('Weapon count', AT.weaponCount, 4, t.counts.weapons),
            ints('Projectile art: facings', AT.projectileArtDirections, WEAPON_SLOTS),
            field('Projectile art count', AT.projectileArtCount, 1, data[AT.projectileArtCount]),
            field('Building art count', AT.buildingArtCount, 4, view.getInt32(AT.buildingArtCount, true)),
            ints('Building art: facings', AT.buildingArtDirections, BUILDING_ART_SLOTS),
            field('Building count', AT.buildingCount, 1, t.counts.buildings),
            nameTable('Building names', AT.buildingNames, BUILDING_SLOTS, 450, t.buildings),
            nameTable('Weapon names', AT.weaponNames, WEAPON_SLOTS, 50, t.weapons),
            nameTable('Explosion names', AT.explosionNames, EXPLOSION_SLOTS, 50, t.explosions),
            nameTable('Unit names', AT.unitNames, UNIT_SLOTS, 450, t.units),
            nameTable('Unit group names', AT.unitGroupNames, UNIT_SLOTS, 50, t.unitGroups),
            nameTable('Building group names', AT.buildingGroupNames, BUILDING_SLOTS, 50, t.buildingGroups),
            field('Group IDs', AT.groupIds, 86, '86 bytes', 'What the game uses each unit and building group for (the carryall’s, and so on).'),
            ints('Animation art: flags', AT.animationArtFlags, EXPLOSION_SLOTS),
            field('Building animation frames', AT.buildingAnimationFrames, BUILDING_SLOTS, `${BUILDING_SLOTS} bytes`),
            field('Build-up art frames', AT.buildupArtFrames, BUILDING_SLOTS, `${BUILDING_SLOTS} bytes`),
            field('Building group count', AT.buildingGroupCount, 1, t.counts.buildingGroups),
            field('Unit group count', AT.unitGroupCount, 1, t.counts.unitGroups),
        ];
        if (data.length > TEMPLATES_SIZE)
            fields.push(
                field(
                    'After the original layout',
                    TEMPLATES_SIZE,
                    data.length - TEMPLATES_SIZE,
                    `${(data.length - TEMPLATES_SIZE).toLocaleString('en-US')} bytes`,
                    'Files made for the community patch add more explosions here; not read.'
                )
            );

        // References past their tables.
        const past: string[] = [];
        for (let i = 0; i < t.counts.units; i++) {
            const b = AT.units + i * UNIT_SIZE;
            if (data[b + 1] >= t.counts.unitGroups) past.push(`${titleCase(t.units[i])}’s unit group (${data[b + 1]})`);
            for (const w of [12, 13]) if (data[b + w] !== 0xff && data[b + w] >= t.counts.weapons) past.push(`${titleCase(t.units[i])}’s weapon (${data[b + w]})`);
        }
        for (let i = 0; i < t.counts.buildings; i++) {
            const b = AT.buildings + i * BUILDING_SIZE;
            if (data[b + 136] >= t.counts.buildingGroups) past.push(`${titleCase(t.buildings[i])}’s building group (${data[b + 136]})`);
            for (const w of [12, 13]) if (data[b + w] !== 0xff && data[b + w] >= t.counts.weapons) past.push(`${titleCase(t.buildings[i])}’s weapon (${data[b + w]})`);
        }
        if (past.length)
            warnings.push(`${past.length === 1 ? 'A reference is' : `${past.length} references are`} past the end of its table: ${past.slice(0, 6).join(', ')}${past.length > 6 ? ', …' : ''}.`);

        // A table of everything, by kind.
        const rows: TableRow[] = [];
        const weaponName = (v: number) => (v === 0xff || v >= t.counts.weapons ? '' : titleCase(t.weapons[v]));
        for (let i = 0; i < t.counts.units; i++) {
            const b = AT.units + i * UNIT_SIZE;
            rows.push({
                group: 'Units',
                cells: {
                    name: titleCase(t.units[i]),
                    kind: titleCase(t.unitGroups[data[b + 1]] ?? ''),
                    houses: houses(data[b]),
                    cost: String(view.getUint32(b + 28, true)),
                    hp: String(view.getUint32(b + 4, true)),
                    speed: String(view.getUint32(b + 8, true)),
                    weapons: [weaponName(data[b + 12]), weaponName(data[b + 13])].filter(Boolean).join(', '),
                    tech: String((data[b + 36] << 24) >> 24),
                },
            });
        }
        for (let i = 0; i < t.counts.buildings; i++) {
            const b = AT.buildings + i * BUILDING_SIZE;
            rows.push({
                group: 'Buildings',
                cells: {
                    name: titleCase(t.buildings[i]),
                    kind: titleCase(t.buildingGroups[data[b + 136]] ?? ''),
                    houses: houses(data[b + 4]),
                    cost: String(view.getUint32(b + 28, true)),
                    hp: String(view.getUint32(b, true)),
                    speed: '',
                    weapons: [weaponName(data[b + 12]), weaponName(data[b + 13])].filter(Boolean).join(', '),
                    tech: String((data[b + 16] << 24) >> 24),
                },
            });
        }
        for (let i = 0; i < t.counts.weapons; i++) {
            const b = AT.weapons + i * WEAPON_SIZE;
            rows.push({
                group: 'Weapons',
                cells: {
                    name: titleCase(t.weapons[i]),
                    kind: `damage ${view.getUint32(b + 4, true)}, range ${view.getUint32(b + 24, true)}`,
                    houses: '',
                    cost: '',
                    hp: '',
                    speed: String(view.getUint32(b, true)),
                    weapons: '',
                    tech: '',
                },
            });
        }

        return {
            title: 'Rules (Dune 2000 Templates.bin)',
            summary: [
                ['Units', `${t.counts.units} templates, in ${t.counts.unitGroups} groups`],
                ['Buildings', `${t.counts.buildings} templates, in ${t.counts.buildingGroups} groups`],
                ['Weapons', String(t.counts.weapons)],
                ['Explosions', String(t.counts.explosions)],
            ],
            fields,
            preview: {
                kind: 'table',
                columns: [
                    { key: 'name', label: 'Name' },
                    { key: 'kind', label: 'Group' },
                    { key: 'houses', label: 'Houses' },
                    { key: 'cost', label: 'Cost', numeric: true },
                    { key: 'hp', label: 'Hit points', numeric: true },
                    { key: 'speed', label: 'Speed', numeric: true },
                    { key: 'weapons', label: 'Weapons' },
                    { key: 'tech', label: 'Tech level', numeric: true },
                ],
                groups: ['Units', 'Buildings', 'Weapons'],
                rows,
            },
            warnings,
        };
    },
};

export default parser;
