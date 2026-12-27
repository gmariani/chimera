import { FieldReader, n, plural } from '../../core/field-reader';
import type { FormatParser } from '../../core/types';
import { ticks } from './parts';

/**
 * Dune 2000's game variables (VARS.BIN, in its DATA\BIN): 80 bytes the game reads straight into its rules: how fast
 * harvesters load and unload spice, how the starport's stock and prices change, how far units go to refineries and repair
 * pads, how much is repaired at a time, the sandworms' appetite and sleep, crates, the Death Hand's accuracy.
 *
 * As OpenD2K names the fields (src/formats/vars.hpp, from the game's Mission__LoadVarsFile; GPL 3, facts only). Known by
 * its name: nothing in 80 bytes of small numbers tells it from others.
 */

interface Variable {
    size: 1 | 4;
    name: string;
    term: string;
    note: string;
    show?: (v: number) => string;
}
const unknown = 'What the game does with it isn’t known.';
const cellsAway = (v: number) => (v > 0 ? `${n(v)} (${Number(Math.sqrt(v).toFixed(1))} cells)` : n(v));
const hundreds = (v: number) => ticks(v * 100);

/** In the file's order, one after another. */
const FIELDS: Variable[] = [
    { size: 4, name: 'Harvester unload delay', term: 'harvestUnloadDelay', show: ticks, note: 'How long a harvester at a refinery takes to unload each load of spice.' },
    { size: 4, name: 'Spice a load is worth', term: 'harvestBlobValue', note: 'The credits a load of spice brings in.' },
    { size: 4, name: 'Harvester load delay', term: 'harvestLoadSpiceDelay', show: ticks, note: 'How long a harvester out on the spice takes to pick up each load.' },
    { size: 4, name: 'Starport update delay', term: 'starportUpdateDelay', show: ticks, note: 'How often the starport’s prices change.' },
    { size: 4, name: 'Starport stock increase delay', term: 'starportStockIncreaseDelay', show: ticks, note: 'How often the starport may get more units to sell.' },
    { size: 4, name: 'Starport stock increase chance', term: 'starportStockIncreaseProb', note: 'How likely it is, each time, that there’s one more of a unit.' },
    { size: 4, name: 'Starport price variation', term: 'starportCostVariationPercent', show: (v) => `${n(v)}%`, note: 'How far the starport’s prices can move from a unit’s usual cost.' },
    { size: 4, name: 'Starport frigate delay', term: 'starportFrigateDelay', show: ticks, note: 'How long an order from the starport takes to arrive.' },
    {
        size: 4,
        name: 'Refinery effect, across',
        term: 'refineryExplosionOffsetX',
        show: (v) => plural(v, 'pixel'),
        note: 'Where the effect of spice being refined is drawn on a refinery: how far right.',
    },
    {
        size: 4,
        name: 'Refinery effect, down',
        term: 'refineryExplosionOffsetY',
        show: (v) => plural(v, 'pixel'),
        note: 'Where the effect of spice being refined is drawn on a refinery: how far down. Below 0 is up.',
    },
    {
        size: 4,
        name: 'Harvester drive distance',
        term: 'HarvesterDriveDistance',
        show: cellsAway,
        note: 'How far a harvester drives itself before a carryall is asked to lift it. Stored as the distance in cells, squared.',
    },
    {
        size: 4,
        name: 'Repair drive distance',
        term: 'RepairDriveDistance',
        show: cellsAway,
        note: 'How far a unit drives to be repaired before a carryall is asked to lift it. Stored as the distance in cells, squared.',
    },
    { size: 4, name: 'Building repair amount', term: 'BuildingRepairValue', show: (v) => plural(v, 'hit point'), note: 'What a building gets back for each step of repair.' },
    { size: 4, name: 'Unit repair amount', term: 'UnitRepairValue', show: (v) => plural(v, 'hit point'), note: 'What a unit on a repair pad gets back for each step of repair.' },
    { size: 4, name: 'Single player delay', term: 'SinglePlayerDelay', note: unknown },
    { size: 1, name: 'Number of Fremen', term: 'NumberOfFremen', note: 'How many Fremen the Atreides palace sends each time.' },
    { size: 1, name: 'Sandworm appetite', term: 'SandWormAppetite', show: (v) => plural(v, 'unit'), note: 'How many units a sandworm eats before it goes to sleep.' },
    { size: 1, name: 'Sandworm first sleep', term: 'SandWormInitialSleep', show: hundreds, note: 'How long before sandworms first appear. Stored in hundreds of ticks.' },
    { size: 1, name: 'Sandworm sleep after eating', term: 'SandWormFedSleep', show: hundreds, note: 'How long a sandworm that has eaten its fill sleeps. Stored in hundreds of ticks.' },
    { size: 1, name: 'Sandworm sleep after being shot', term: 'SandWormShotSleep', show: hundreds, note: 'How long a sandworm driven off by weapons sleeps. Stored in hundreds of ticks.' },
    { size: 1, name: 'Number of crates', term: 'NumberOfCrates', note: 'How many crates can be on the map at once in a multiplayer game.' },
    { size: 1, name: 'Crates for each player', term: 'CratesPerPlayer', show: (v) => (v ? 'Yes' : 'No'), note: 'Whether the number of crates is multiplied by the number of players.' },
    { size: 1, name: 'Devastator self-destruct delay', term: 'DevastatorExplodeDelay', show: ticks, note: 'How long a devastator told to blow itself up takes to do it.' },
    { size: 4, name: 'Ignore distance', term: 'IgnoreDistance', note: unknown },
    { size: 4, name: 'Cash in a crate', term: 'CrateCash', show: (v) => plural(v, 'credit'), note: 'What a crate of money gives whoever picks it up.' },
    { size: 1, name: 'Show warnings', term: 'ShowWarnings', show: (v) => (v ? 'Yes' : 'No'), note: unknown },
    { size: 1, name: 'Death Hand accuracy', term: 'DeathHandAccuracy', show: (v) => plural(v, 'cell'), note: 'How far from its target a Death Hand missile can land. The lower, the closer.' },
];

const parser: FormatParser = {
    parse(data) {
        if (data.length < 0x4e) throw new Error(`This isn’t Dune 2000’s VARS.BIN: it’s ${data.length} bytes, less than the 78 its variables take.`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const warnings: string[] = [];
        if (data.length !== 80) warnings.push(`It’s ${data.length} bytes; the game’s is 80.`);
        const r = new FieldReader(data, 0);
        const text: string[] = [];
        for (const { size, name, term, note, show } of FIELDS) {
            const v = size === 1 ? r.u8(name, term, { note, show }) : r.i32(name, term, { note, show });
            text.push(`${name}: ${n(v)}`);
        }
        r.bytes('Padding', undefined, Math.min(2, data.length - r.at), 'Rounds the variables up to a multiple of 4 bytes.');
        r.bytes('More', undefined, data.length - r.at, 'Past the 80 bytes the original game reads.');
        return {
            title: 'Game variables (Dune 2000 VARS.BIN)',
            summary: [
                ['Spice a load is worth', String(view.getInt32(0x04, true))],
                ['Cash in a crate', String(view.getInt32(0x48, true))],
            ],
            fields: r.fields,
            preview: { kind: 'text', text: text.join('\n') },
            end: Math.max(80, data.length),
            warnings,
        };
    },
};

export default parser;
