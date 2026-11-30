import { field } from '../../core/bytes';
import type { Field, FormatParser, Link, TableRow } from '../../core/types';
import { templateNames, titleCase } from './templates-layout';

/**
 * Dune 2000's special numbers (TILEDATA.BIN, in its DATA\BIN): what each of a map's special numbers below 1,000 puts
 * on its cell when the mission starts. 1,000 entries of 4 bytes: a 16-bit index, a side, and its kind: 0 a unit group,
 * 128 a building group (both named in Templates.bin), 1 a misc object, 2 an explosion, 255 nothing. The game builds in
 * a few numbers of its own (1 and 2 spice, 23 a player's start, 41 to 45 spice blooms), whose entries here it doesn't
 * use.
 *
 * As D2kEditor and OpenD2K read it (_structures.pas, MIT; src/formats/bintables.hpp, GPL 3, facts only). Checked
 * against the game's, and against OpenRA's table of the same numbers.
 */

const SIDES = ['Atreides', 'Harkonnen', 'Ordos', 'Emperor', 'Fremen', 'Smugglers', 'Mercenaries', 'Sandworms'];
const KINDS: Record<number, string> = { 0: 'unit', 1: 'misc object', 2: 'explosion', 128: 'building', 255: 'nothing' };
const BUILT_IN: Record<number, string> = {
    1: 'thin spice',
    2: 'thick spice',
    23: 'where a player starts',
    41: 'spice bloom',
    42: 'spice bloom',
    43: 'spice bloom',
    44: 'spice bloom',
    45: 'spice bloom',
};

const parser: FormatParser = {
    parse(data, context) {
        if (data.length !== 4000) throw new Error(`This isn’t Dune 2000’s TILEDATA.BIN: it’s ${data.length.toLocaleString('en-US')} bytes, not 4,000.`);
        const links: Link[] = [];
        const templatesFile = context.find?.('TEMPLATES.BIN')[0];
        if (context.find) links.push({ name: 'TEMPLATES.BIN', role: 'The unit and building groups’ names', source: templatesFile?.source });
        const t = templatesFile ? templateNames(templatesFile.data) : null;
        const warnings: string[] = [];
        const fields: Field[] = [];
        const rows: TableRow[] = [];
        let unknownKinds = 0;
        const name = (kind: number, index: number) =>
            kind === 0
                ? t?.unitGroups[index]
                    ? titleCase(t.unitGroups[index])
                    : `unit group ${index}`
                : kind === 128
                  ? t?.buildingGroups[index]
                      ? titleCase(t.buildingGroups[index])
                      : `building group ${index}`
                  : `${KINDS[kind] ?? 'kind'} ${index}`;
        for (let n = 0; n < 1000; n++) {
            const at = n * 4;
            const [index, side, kind] = [data[at] | (data[at + 1] << 8), data[at + 2], data[at + 3]];
            if (kind === 255) {
                // A run of numbers that place nothing, together.
                let m = n;
                while (m + 1 < 1000 && data[(m + 1) * 4 + 3] === 255) m++;
                fields.push(field(m > n ? `${n}–${m}` : `${n}`, at, (m - n + 1) * 4, 'nothing'));
                n = m;
                continue;
            }
            if (!KINDS[kind]) unknownKinds++;
            const said = `${side < 8 ? `${SIDES[side]} ` : `side ${side} `}${name(kind, index)}`;
            fields.push({
                name: `${n}`,
                offset: at,
                length: 4,
                value: BUILT_IN[n] ? `${said} (the game places ${BUILT_IN[n]} instead)` : said,
                children: [field('Index', at, 2, index), field('Side', at + 2, 1, side < 8 ? `${side}: ${SIDES[side]}` : side), field('Kind', at + 3, 1, `${kind}: ${KINDS[kind] ?? 'unknown'}`)],
            });
            rows.push({
                group: KINDS[kind] ?? 'unknown',
                cells: { number: String(n), side: SIDES[side] ?? String(side), what: name(kind, index), note: BUILT_IN[n] ? `the game places ${BUILT_IN[n]} instead` : '' },
            });
        }
        if (unknownKinds) warnings.push(`${unknownKinds} ${unknownKinds === 1 ? 'entry is' : 'entries are'} of a kind that isn’t 0, 1, 2, 128 or 255.`);
        return {
            title: 'Special numbers (Dune 2000 TILEDATA.BIN)',
            summary: [
                ['Numbers that place something', rows.length.toLocaleString('en-US')],
                ['Units', String(rows.filter((r) => r.group === 'unit').length)],
                ['Buildings', String(rows.filter((r) => r.group === 'building').length)],
            ],
            fields,
            preview: {
                kind: 'table',
                columns: [
                    { key: 'number', label: 'Number', numeric: true },
                    { key: 'side', label: 'Side' },
                    { key: 'what', label: 'What it places' },
                    { key: 'note', label: 'Note' },
                ],
                groups: ['unit', 'building', 'misc object', 'explosion'],
                rows,
            },
            links,
            warnings,
        };
    },
};

export default parser;
