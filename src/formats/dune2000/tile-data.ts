import { field } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import type { FormatParser, Link, TableRow } from '../../core/types';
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

/** What the game does itself with numbers in a run that places nothing. */
const builtIn = (from: number, to: number) => {
    const own = Object.keys(BUILT_IN)
        .map(Number)
        .filter((k) => k >= from && k <= to);
    return own.length ? ` The game has meanings of its own for ${own.join(', ')}.` : '';
};

const parser: FormatParser = {
    parse(data, context) {
        if (data.length !== 4000) throw new Error(`This isn’t Dune 2000’s TILEDATA.BIN: it’s ${data.length.toLocaleString('en-US')} bytes, not 4,000.`);
        const links: Link[] = [];
        const templatesFile = context.find?.('TEMPLATES.BIN')[0];
        if (context.find) links.push({ name: 'TEMPLATES.BIN', role: 'The unit and building groups’ names', source: templatesFile?.source });
        const t = templatesFile ? templateNames(templatesFile.data) : null;
        const warnings: string[] = [];
        const r = new FieldReader(data, 0);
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
        for (let k = 0; k < 1000; k++) {
            const at = k * 4;
            const [index, side, kind] = [data[at] | (data[at + 1] << 8), data[at + 2], data[at + 3]];
            r.at = at;
            if (kind === 255) {
                // A run of numbers that place nothing, together.
                let m = k;
                while (m + 1 < 1000 && data[(m + 1) * 4 + 3] === 255) m++;
                r.push(
                    field(
                        m > k ? `${k}–${m}` : `${k}`,
                        at,
                        (m - k + 1) * 4,
                        'Nothing',
                        `${m > k ? 'These numbers place' : 'This number places'} nothing: each entry’s kind is 255.${builtIn(k, m)}`,
                        m > k ? `TTileDataBinFile[${k}..${m}]` : `TTileDataBinFile[${k}]`
                    )
                );
                k = m;
                continue;
            }
            if (!KINDS[kind]) unknownKinds++;
            const said = `${side < 8 ? `${SIDES[side]} ` : `side ${side} `}${name(kind, index)}`;
            r.group(
                `${k}`,
                `TTileDataBinFile[${k}]`,
                () => {
                    r.u16('Which one', 'index', {
                        show: (v) => (kind === 0 || kind === 128 ? `${name(kind, v)} (${v})` : n(v)),
                        note:
                            kind === 0
                                ? 'A unit group of Templates.bin, counted from 0.'
                                : kind === 128
                                  ? 'A building group of Templates.bin, counted from 0.'
                                  : 'Which of its kind it is, counted from 0.',
                    });
                    r.u8('Side', 'side', { show: (v) => (SIDES[v] ? `${SIDES[v]} (${v})` : `Unknown (${v})`), note: 'Who it belongs to.' });
                    r.u8('Kind', 'stype', {
                        show: (v) => (KINDS[v] ? `${KINDS[v][0].toUpperCase()}${KINDS[v].slice(1)} (${v})` : `Unknown (${v})`),
                        note: 'What sort of thing it places: 0 a unit, 1 a misc object, 2 an explosion, 128 a building, 255 nothing.',
                    });
                    return BUILT_IN[k] ? `${said} (the game places ${BUILT_IN[k]} instead)` : said;
                },
                `What a map’s cell with the special number ${k} gets when the mission starts.${BUILT_IN[k] ? ' The game has a meaning of its own for this number, and doesn’t use this entry.' : ''}`
            );
            rows.push({
                group: KINDS[kind] ?? 'unknown',
                cells: { number: String(k), side: SIDES[side] ?? String(side), what: name(kind, index), note: BUILT_IN[k] ? `the game places ${BUILT_IN[k]} instead` : '' },
            });
        }
        if (unknownKinds) warnings.push(`${unknownKinds} ${unknownKinds === 1 ? 'entry is' : 'entries are'} of a kind that isn’t 0, 1, 2, 128 or 255.`);
        return {
            title: 'Special numbers (Dune 2000 TILEDATA.BIN)',
            summary: [
                ['Numbers that place something', rows.length.toLocaleString('en-US')],
                ['Units', String(rows.filter((row) => row.group === 'unit').length)],
                ['Buildings', String(rows.filter((row) => row.group === 'building').length)],
            ],
            fields: r.fields,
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
