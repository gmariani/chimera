import { field } from '../../core/bytes';
import type { Field, FormatParser } from '../../core/types';

/**
 * Dune 2000's game variables (VARS.BIN, in its DATA\BIN): 80 bytes the game reads straight into its rules: how fast
 * harvesters load and unload spice, how the starport's stock and prices change, how far units go to refineries and repair
 * pads, how much is repaired at a time, the sandworms' appetite and sleep, crates, the Death Hand's accuracy.
 *
 * As OpenD2K names the fields (src/formats/vars.hpp, from the game's Mission__LoadVarsFile; GPL 3, facts only). Known by
 * its name: nothing in 80 bytes of small numbers tells it from others.
 */

const FIELDS: [at: number, size: 1 | 4, name: string, note?: string][] = [
    [0x00, 4, 'Harvester unload delay', 'Ticks for each load of spice unloaded.'],
    [0x04, 4, 'Spice a load is worth'],
    [0x08, 4, 'Harvester load delay', 'Ticks for each load of spice picked up.'],
    [0x0c, 4, 'Starport update delay'],
    [0x10, 4, 'Starport stock increase delay'],
    [0x14, 4, 'Starport stock increase chance'],
    [0x18, 4, 'Starport price variation', 'In percent.'],
    [0x1c, 4, 'Starport frigate delay'],
    [0x20, 4, 'Refinery explosion offset, x'],
    [0x24, 4, 'Refinery explosion offset, y'],
    [0x28, 4, 'Harvester drive distance', 'How far a harvester goes to a refinery, in cells squared.'],
    [0x2c, 4, 'Repair drive distance', 'In cells squared.'],
    [0x30, 4, 'Building repair amount', 'Hit points for each step.'],
    [0x34, 4, 'Unit repair amount', 'Hit points for each step.'],
    [0x38, 4, 'Single player delay'],
    [0x3c, 1, 'Number of Fremen'],
    [0x3d, 1, 'Sandworm appetite'],
    [0x3e, 1, 'Sandworm first sleep'],
    [0x3f, 1, 'Sandworm sleep after eating'],
    [0x40, 1, 'Sandworm sleep after being shot'],
    [0x41, 1, 'Number of crates'],
    [0x42, 1, 'Crates for each player'],
    [0x43, 1, 'Devastator self-destruct delay'],
    [0x44, 4, 'Ignore distance'],
    [0x48, 4, 'Cash in a crate'],
    [0x4c, 1, 'Show warnings'],
    [0x4d, 1, 'Death Hand accuracy'],
];

const parser: FormatParser = {
    parse(data) {
        if (data.length < 0x4e) throw new Error(`This isn’t Dune 2000’s VARS.BIN: it’s ${data.length} bytes, less than the 78 its variables take.`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const warnings: string[] = [];
        if (data.length !== 80) warnings.push(`It’s ${data.length} bytes; the game’s is 80.`);
        const fields: Field[] = FIELDS.map(([at, size, name, note]) => field(name, at, size, size === 1 ? data[at] : view.getInt32(at, true).toLocaleString('en-US'), note));
        fields.push(field('Padding', 0x4e, Math.min(2, data.length - 0x4e)));
        if (data.length > 80) fields.push(field('More', 80, data.length - 80, `${data.length - 80} bytes`));
        return {
            title: 'Game variables (Dune 2000 VARS.BIN)',
            summary: [
                ['Spice a load is worth', String(view.getInt32(0x04, true))],
                ['Cash in a crate', String(view.getInt32(0x48, true))],
            ],
            fields,
            preview: { kind: 'text', text: FIELDS.map(([at, size, name]) => `${name}: ${size === 1 ? data[at] : view.getInt32(at, true).toLocaleString('en-US')}`).join('\n') },
            end: Math.max(80, data.length),
            warnings,
        };
    },
};

export default parser;
