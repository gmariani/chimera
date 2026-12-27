import type { FormatParser, Link, TableRow } from '../../core/types';
import { HOUSES } from './parts';
import { d2kStrings } from './strings-sniff';
import { ARMOUR_SIZE, paddedName } from './tables-sniff';
import { templateFields } from './templates-fields';
import { AT, BUILDING_SIZE, TEMPLATES_SIZE, templateNames, titleCase, UNIT_SIZE, WEAPON_SIZE } from './templates-layout';

/**
 * Dune 2000's rules (Templates.bin, in its DATA\BIN, made by Intelligent Games): a template for each unit (256 bytes),
 * building (268), weapon (28) and explosion (8), in tables of 60, 100, 64 and 64 with counts saying how many are used;
 * the art tables saying which frames of DATA.R8 each draws with; and the names, of each template and of the unit and
 * building groups the maps and missions refer to (a group is one kind, whose versions differ by house). 133,140 bytes.
 *
 * As D2kEditor lays it out (_structures.pas, MIT) and OpenD2K names its fields (src/formats/templates.hpp, GPL 3; facts
 * only), with the flags' and behaviors' names as D2kEditor has them (templates-lists.ts). What the numbers are measured in is
 * OpenD2K's too (src/game). The bytes from 171 of a unit's
 * template and 141 of a building's are the community patch's (zero in the original game's file). Checked against
 * Dune 2000's own: 27 units, 62 buildings, 32 weapons and 59 explosions, every reference within its table.
 */

const houses = (mask: number) => (mask ? HOUSES.filter((_, i) => mask & (1 << i)).join(', ') : 'none');

const parser: FormatParser = {
    parse(data, context) {
        const t = templateNames(data);
        if (!t)
            throw new Error(
                `This isn’t Dune 2000’s Templates.bin: it’s ${data.length.toLocaleString('en-US')} bytes (the game’s are ${TEMPLATES_SIZE.toLocaleString('en-US')}), or its counts are past its tables.`
            );
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const warnings: string[] = [];
        // SAMPLES.UIB and ARMOUR.BIN, which name the sounds, armors and warheads the templates point at.
        const links: Link[] = [];
        const soundsFile = context.find?.('SAMPLES.UIB')[0];
        const armorFile = context.find?.('ARMOUR.BIN').find((c) => c.data.length >= ARMOUR_SIZE);
        if (context.find) {
            links.push({ name: 'SAMPLES.UIB', role: 'The sounds’ names', source: soundsFile?.source });
            links.push({ name: 'ARMOUR.BIN', role: 'The names of armor types and warheads', source: armorFile?.source });
        }
        const armorNames = (at: number, count: number, most: number) => (armorFile ? Array.from({ length: Math.min(count, most) }, (_, i) => paddedName(armorFile.data, at + i * 50, 50) ?? '') : null);
        const fields = templateFields(data, t, {
            sounds: soundsFile
                ? (d2kStrings(soundsFile.data, true)
                      ?.filter((_, i) => i % 2 === 0)
                      .map((s) => s.text) ?? null)
                : null,
            warheads: armorNames(600, armorFile?.data[2700] ?? 0, 30),
            armors: armorNames(2100, armorFile?.data[2701] ?? 0, 12),
        });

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
            links,
            warnings,
        };
    },
};

export default parser;
