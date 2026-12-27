import { FieldReader } from '../../core/field-reader';
import type { FormatParser, TableRow } from '../../core/types';
import { paddedName } from './tables-sniff';

/**
 * Dune 2000's speeds (SPEED.BIN, in its DATA\BIN): how fast each kind of unit (infantry, tracked, wheeled, flying)
 * crosses each of 8 kinds of ground, as a float that multiplies its speed; then the 4 kinds' names (32 bytes each) and
 * 128 zeros. A tile's kind of ground is in its tile set's TILEATR*.BIN (bits 29 to 31), and a unit's kind in its
 * template in Templates.bin. 384 bytes.
 *
 * As OpenD2K reads it (src/formats/bintables.cpp, GPL 3; facts only); the ground kinds' names as D2kEditor's tileset
 * editor has them (MIT). Checked against the game's.
 */

const GROUND: Record<number, string> = { 1: 'rock', 2: 'dunes', 4: 'rough rock' };

const parser: FormatParser = {
    parse(data) {
        if (data.length !== 384) throw new Error(`This isn’t Dune 2000’s SPEED.BIN: it’s ${data.length.toLocaleString('en-US')} bytes, not 384.`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const names = Array.from({ length: 4 }, (_, i) => paddedName(data, 128 + i * 32, 32) ?? `kind ${i}`);
        const value = (g: number, k: number) => Math.round(view.getFloat32((g * 4 + k) * 4, true) * 1000) / 1000;
        const warnings: string[] = [];
        const odd = [...Array(32).keys()].filter((i) => !(view.getFloat32(i * 4, true) >= 0)).length;
        if (odd) warnings.push(`${odd} of its speeds aren’t numbers of 0 or more.`);
        if (data.subarray(256).some((b) => b)) warnings.push('Its last 128 bytes, zeros in the game’s, aren’t all zero.');
        const rows: TableRow[] = Array.from({ length: 8 }, (_, g) => ({
            group: 'Ground',
            cells: { ground: `${g}${GROUND[g] ? ` (${GROUND[g]})` : ''}`, ...Object.fromEntries(names.map((_, k) => [`k${k}`, String(value(g, k))])) },
        }));
        const r = new FieldReader(data, 0);
        r.group(
            'Speeds',
            'Values',
            () => {
                for (let g = 0; g < 8; g++)
                    r.group(
                        `Ground ${g}${GROUND[g] ? ` (${GROUND[g]})` : ''}`,
                        `Values[${g}]`,
                        () =>
                            names.forEach((name, k) => {
                                r.f32(name, `Values[${g}][${k}]`, {
                                    show: () => `× ${value(g, k)}`,
                                    note: 'What its own speed is multiplied by on this ground: 1 is full speed, 0.5 half.',
                                });
                            }),
                        'How fast each kind of unit crosses this kind of ground. A tile’s kind of ground is in its tile set’s TILEATR file.'
                    );
                return '8 kinds of ground × 4 kinds of unit';
            },
            'A row for each kind of ground, with a speed in it for each kind of unit.'
        );
        r.group(
            'Unit kinds',
            'SpeedNameStrings',
            () =>
                names.forEach((_, k) => r.fixed(`Kind ${k}`, `SpeedNameStrings[${k}]`, 32, 'The name of a kind of unit, which is a column of the speeds above. 32 characters, filled out with zeros.')),
            'What the four kinds of unit are called. A unit’s own kind is its speed type, in Templates.bin.'
        );
        r.bytes('Unused', '_ZeroBytes', 128, 'Zeros in the game’s own file.');
        return {
            title: 'Speeds (Dune 2000 SPEED.BIN)',
            summary: [['Unit kinds', names.join(', ')]],
            fields: r.fields,
            preview: { kind: 'table', columns: [{ key: 'ground', label: 'Ground' }, ...names.map((n, k) => ({ key: `k${k}`, label: n, numeric: true }))], groups: ['Ground'], rows },
            warnings,
        };
    },
};

export default parser;
