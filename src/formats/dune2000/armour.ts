import { FieldReader } from '../../core/field-reader';
import type { FormatParser, TableRow } from '../../core/types';
import { pixels } from './parts';
import { ARMOUR_SIZE, paddedName } from './tables-sniff';

/**
 * Dune 2000's armor table (ARMOUR.BIN, in its DATA\BIN): for each of 30 warheads, the percent of its damage done to
 * each of 12 armor types, its blast radius and the death its infantry die; then the warheads' and armor types' names
 * (50 bytes each) and how many of each are used. A weapon's template (Templates.bin) names its warhead; a unit's or
 * building's, its armor type. 2,702 bytes; files made for the community patch's games are longer, and the game reads
 * the first 2,702.
 *
 * As OpenD2K reads it (src/formats/bintables.cpp, GPL 3; facts only) and D2kEditor lays it out (_structures.pas, MIT).
 * Checked against the game's: 14 warheads, 10 armor types.
 */

const parser: FormatParser = {
    parse(data) {
        if (data.length < ARMOUR_SIZE) throw new Error(`This isn’t Dune 2000’s ARMOUR.BIN: it’s ${data.length.toLocaleString('en-US')} bytes, less than ${ARMOUR_SIZE.toLocaleString('en-US')}.`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const warnings: string[] = [];
        const [warheadCount, armourCount] = [data[2700], data[2701]];
        if (warheadCount > 30) warnings.push(`It says ${warheadCount} warheads are used, but there’s room for 30.`);
        if (armourCount > 12) warnings.push(`It says ${armourCount} armor types are used, but there’s room for 12.`);
        const name = (at: number) => paddedName(data, at, 50) ?? '(not text)';
        const warheads = Array.from({ length: 30 }, (_, i) => name(600 + i * 50));
        const armours = Array.from({ length: 12 }, (_, i) => name(2100 + i * 50));
        const usedArmour = Math.min(armourCount, 12);

        const r = new FieldReader(data, 0);
        r.group(
            'Warheads',
            'WarheadEntries',
            () => {
                for (let w = 0; w < 30; w++)
                    r.group(
                        `Warhead ${w}${w < warheadCount ? ` “${warheads[w]}”` : ' (unused)'}`,
                        `WarheadEntries[${w}]`,
                        () => {
                            r.group(
                                'Damage against each armor',
                                'VersusArmorType',
                                () => {
                                    armours.forEach((a, k) =>
                                        r.u8(k < usedArmour ? a : `Armor ${k} (unused)`, `VersusArmorType[${k}]`, {
                                            show: (v) => `${v}%`,
                                            note: 'How much of the weapon’s damage this armor lets through.',
                                        })
                                    );
                                },
                                'A percentage for each type of armor: at 100% a hit does all of the weapon’s damage, at 0% none.'
                            );
                            r.u32('Radius', 'Radius', { show: pixels, note: 'How far from where it hits it still does damage. A cell of the map is 32 pixels.' });
                            r.u32('Infantry death', 'InfDeath', { note: 'Which of the infantry’s ways of dying is drawn when this kills one, counted from 0.' });
                        },
                        w < warheadCount
                            ? 'What a weapon hits with: how much it hurts each type of armor, and how far around. Weapons name one by its number.'
                            : 'Room for another warhead. The game uses only as many as the count below says.'
                    );
                return `${warheadCount} of 30 used`;
            },
            'What the game’s weapons hit with. The same shot can be deadly to infantry and harmless to a wall: that’s decided here.'
        );
        r.group(
            'Warhead names',
            'WarheadStrings',
            () => warheads.forEach((_, i) => r.fixed(`Name of warhead ${i}`, `WarheadStrings[${i}]`, 50, 'What its makers called it. 50 characters, filled out with zeros.')),
            'A name for each warhead above, in the same order.'
        );
        r.group(
            'Armor names',
            'ArmourTypeStrings',
            () => armours.forEach((_, i) => r.fixed(`Name of armor ${i}`, `ArmourTypeStrings[${i}]`, 50, 'What this type of armor is called. 50 characters, filled out with zeros.')),
            'A name for each type of armor. Units and buildings name theirs by its number, in Templates.bin.'
        );
        r.u8('Warheads used', 'WarheadCount', { note: 'How many of the 30 warheads the game uses.' });
        r.u8('Armor types used', 'ArmourTypeCount', { note: 'How many of the 12 types of armor the game uses.' });
        if (data.length > ARMOUR_SIZE)
            r.bytes('After the game’s table', undefined, data.length - ARMOUR_SIZE, 'The community patch’s games add more here. The original game reads only the first 2,702 bytes.');
        const rows: TableRow[] = warheads.slice(0, Math.min(warheadCount, 30)).map((w, i) => ({
            group: 'Warheads',
            cells: { warhead: w, radius: String(view.getUint32(i * 20 + 12, true)), ...Object.fromEntries(armours.slice(0, usedArmour).map((_, k) => [`a${k}`, `${data[i * 20 + k]}%`])) },
        }));
        return {
            title: 'Armor table (Dune 2000 ARMOUR.BIN)',
            summary: [
                ['Warheads', String(warheadCount)],
                ['Armor types', armours.slice(0, usedArmour).join(', ')],
            ],
            fields: r.fields,
            preview: {
                kind: 'table',
                columns: [{ key: 'warhead', label: 'Warhead' }, { key: 'radius', label: 'Radius', numeric: true }, ...armours.slice(0, usedArmour).map((a, k) => ({ key: `a${k}`, label: a }))],
                groups: ['Warheads'],
                rows,
            },
            warnings,
        };
    },
};

export default parser;
