import { field } from '../../core/bytes';
import type { Field, FormatParser, Link, Preview, TableRow } from '../../core/types';
import { AI_ARRAYS, AI_FIELDS, AI_SIZE, type AiType } from './mission-ai';
import { CONDITION_KINDS, EVENT_KINDS, VALUE_OPERATIONS, type ArgSpec, type KindSpec } from './mission-kinds';
import { EVENT_SIZE, CONDITION_SIZE, MIS, missionLayout } from './mission-sniff';
import { d2kStrings } from './strings-sniff';
import { templateNames, titleCase, type TemplateNames } from './templates-layout';

/**
 * Dune 2000's missions (.MIS, made by Intelligent Games): _A1V1.MIS beside A1V1.MAP, for each of the campaign's
 * missions. 68,066 bytes: each of the 8 sides' tech level, starting money and house; an AI block for each (7,608
 * bytes); which sides are allies, enemies or neutral; up to 64 events and 48 conditions, the mission's script (an event
 * happens when its conditions hold: a reinforcement, a message, the mission won...); the names of the map's tile set
 * and its tile attributes; a time limit, and 692 bytes not described anywhere. The community patch (D2kEditor 3 and
 * its game) adds up to 256 conditions and 16,384 events after them.
 *
 * As D2kEditor reads them (_mission.pas, its event, condition and AI configuration; MIT) and OpenD2K documents them
 * (docs/formats.md, GPL 3; facts only). Unit and building numbers are templates of Templates.bin, named when it's among
 * the files in use; messages are entries of TEXT.UIB, and sounds of SAMPLES.UIB. Checked against all 43 of the CD's
 * campaign missions and _PRAC.MIS; its two test missions _TESTH.MIS and _TESTO.MIS are laid out otherwise (6,144
 * bytes longer, the tables moved), and aren't read.
 */

const HOUSES = ['Atreides', 'Harkonnen', 'Ordos', 'Emperor', 'Fremen', 'Smugglers', 'Mercenaries', 'Sandworm'];
const ALLEGIANCE = ['ally', 'enemy', 'neutral'];

/** What names the numbers: Templates.bin for units and buildings, TEXT.UIB for messages, SAMPLES.UIB for sounds. */
interface Names {
    templates: TemplateNames | null;
    texts: string[] | null;
    sounds: string[] | null;
    houses: number[];
}

/** A kind, unless it's one of D2kEditor's empty slots (named “#58”, and so on). */
const known = (kind: KindSpec | undefined) => (kind && !/^#\d+$/.test(kind.name) ? kind : undefined);

const sideName = (side: number, n: Names) => (side < 8 ? `side ${side} (${HOUSES[n.houses[side]] ?? `house ${n.houses[side]}`})` : `side ${side}`);

/** An argument as words. */
function argText(spec: ArgSpec, v: number, n: Names, float?: number): string {
    switch (spec.type) {
        case 'side':
            return sideName(v, n);
        case 'bool':
            return v ? 'yes' : 'no';
        case 'list':
            return spec.values?.[v] ?? String(v);
        case 'operation':
            return VALUE_OPERATIONS[v] ?? `operation ${v}`;
        case 'unit':
            return n.templates?.units[v] !== undefined ? titleCase(n.templates.units[v]) : `unit ${v}`;
        case 'building':
            return n.templates?.buildings[v] !== undefined ? titleCase(n.templates.buildings[v]) : `building ${v}`;
        case 'sound':
            return n.sounds?.[v] !== undefined ? `${n.sounds[v]} (${v})` : `sound ${v}`;
        case 'condition':
            return `condition ${v}`;
        case 'float':
            return float !== undefined ? String(Math.round(float * 1000) / 1000) : String(v);
        default:
            return v.toLocaleString('en-US');
    }
}

/**
 * A kind's arguments as words, “Name: value” in order, then its data after a bar. Numbers and yes-or-no arguments that
 * are 0 are left out: the community patch added most of them (a tag, a delay), and the game's own missions leave them 0.
 */
function contents(kind: KindSpec, arg: (k: string) => string, raw: (k: string) => number, data: string): string {
    const parts: string[] = [];
    for (const [k, spec] of Object.entries(kind.args)) {
        if (!spec) continue;
        if ((spec.type === 'number' || spec.type === 'bool' || spec.type === 'sound' || spec.type === 'float') && !raw(k)) continue;
        if (spec.type === 'point' && k !== 'coord0' && !raw(k)) continue;
        parts.push(`${spec.name}: ${arg(k)}`);
    }
    return [parts.join('; '), data].filter(Boolean).join(' | ');
}

const parser: FormatParser = {
    parse(data, context) {
        const layout = missionLayout(data);
        if (!layout)
            throw new Error(
                `This isn’t a Dune 2000 mission: it’s ${data.length.toLocaleString('en-US')} bytes, neither the game’s ${MIS.size.toLocaleString('en-US')} nor the community patch’s longer layout, whose counts must add up to its length.`
            );
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const u32 = (at: number) => view.getUint32(at, true);
        const warnings: string[] = [];
        const links: Link[] = [];

        // Templates.bin, TEXT.UIB and SAMPLES.UIB, for names.
        const templatesFile = context.find?.('TEMPLATES.BIN')[0];
        const textFile = context.find?.('TEXT.UIB')[0];
        const soundsFile = context.find?.('SAMPLES.UIB')[0];
        if (context.find) {
            links.push({ name: 'TEMPLATES.BIN', role: 'The names of units and buildings', source: templatesFile?.source });
            links.push({ name: 'TEXT.UIB', role: 'The messages’ texts', source: textFile?.source });
            links.push({ name: 'SAMPLES.UIB', role: 'The sounds’ names', source: soundsFile?.source });
        }
        const values = (file: { data: Uint8Array } | undefined) => {
            const pairs = file ? d2kStrings(file.data, true) : null;
            return pairs ? pairs.filter((_, i) => i % 2).map((s) => s.text) : null;
        };
        const soundKeys = (() => {
            const pairs = soundsFile ? d2kStrings(soundsFile.data, true) : null;
            return pairs ? pairs.filter((_, i) => !(i % 2)).map((s) => s.text) : null;
        })();
        const names: Names = {
            templates: templatesFile ? templateNames(templatesFile.data) : null,
            texts: values(textFile),
            sounds: soundKeys,
            houses: Array.from(data.subarray(MIS.houses, MIS.houses + 8)),
        };

        // The sides.
        const sideRows: TableRow[] = [];
        const sideFields: Field[] = [];
        for (let s = 0; s < 8; s++) {
            const house = data[MIS.houses + s];
            if (house > 7) warnings.push(`Side ${s}’s house is ${house}: there are 8, numbered 0 to 7.`);
            const allies = Array.from(data.subarray(MIS.allegiance + s * 8, MIS.allegiance + s * 8 + 8));
            const bad = allies.filter((a) => a > 2).length;
            if (bad) warnings.push(`Side ${s}’s allegiance has ${bad} ${bad === 1 ? 'value' : 'values'} past 2 (ally, enemy, neutral).`);
            const ai = MIS.ai + s * AI_SIZE;
            sideRows.push({
                group: 'Sides',
                cells: {
                    side: String(s),
                    house: HOUSES[house] ?? String(house),
                    tech: String(data[MIS.tech + s]),
                    money: u32(MIS.money + s * 4).toLocaleString('en-US'),
                    ai: data[ai + 1] ? 'on' : 'off',
                    allies: allies
                        .map((a, t) => (t !== s && a === 0 ? String(t) : ''))
                        .filter(Boolean)
                        .join(', '),
                    enemies: allies
                        .map((a, t) => (t !== s && a === 1 ? String(t) : ''))
                        .filter(Boolean)
                        .join(', '),
                },
            });
            sideFields.push({ name: `AI of side ${s}`, offset: ai, length: AI_SIZE, value: data[ai + 1] ? 'on' : 'off', children: aiFields(data, view, ai, names) });
        }

        // The conditions.
        const conditionFields: Field[] = [];
        const conditionText: string[] = [];
        for (let i = 0; i < layout.conditions; i++) {
            const at = layout.conditionAt(i);
            const kindNumber = data[at + 25];
            const kind = known(CONDITION_KINDS[kindNumber]);
            const raw: Record<string, number> = {
                coord0: data[at + 12] | (data[at + 16] << 8),
                arg0: data[at + 24],
                arg1: data[at + 26],
                arg2: data[at + 27],
                arg3: u32(at + 4),
                arg4: u32(at),
                arg5: u32(at + 8),
                arg6: u32(at + 20),
            };
            const arg = (k: string) => {
                const spec = kind?.args[k as keyof KindSpec['args']];
                if (k === 'coord0') return `(${data[at + 12]}, ${data[at + 16]})`;
                return spec ? argText(spec, raw[k], names, k === 'arg6' ? view.getFloat32(at + 20, true) : undefined) : String(raw[k]);
            };
            const said = kind ? contents(kind, arg, (k) => (k === 'coord0' ? 1 : raw[k]), '') : '';
            if (!kind) warnings.push(`Condition ${i} is of kind ${kindNumber}, which neither the game nor the community patch has.`);
            conditionText.push(`C${i}  ${kind?.name ?? `kind ${kindNumber}`}${said ? `: ${said}` : ''}`);
            conditionFields.push({
                name: `Condition ${i}`,
                offset: at,
                length: CONDITION_SIZE,
                value: kind?.name ?? `kind ${kindNumber}`,
                children: [
                    field('Second value', at, 4, u32(at)),
                    field('First value', at + 4, 4, u32(at + 4)),
                    field('Value', at + 8, 4, u32(at + 8)),
                    field('X', at + 12, 2, data[at + 12]),
                    field('Variable flags', at + 14, 2, `0x${(data[at + 14] | (data[at + 15] << 8)).toString(16)}`, 'The community patch’s: which arguments are variables.'),
                    field('Y', at + 16, 2, data[at + 16]),
                    field('Unused', at + 18, 2),
                    field('Fraction', at + 20, 4, Math.round(view.getFloat32(at + 20, true) * 1000) / 1000),
                    field('Side', at + 24, 1, data[at + 24]),
                    field('Kind', at + 25, 1, `${kindNumber}: ${kind?.name ?? 'unknown'}`),
                    field('Argument 1', at + 26, 1, data[at + 26]),
                    field('Argument 2', at + 27, 1, data[at + 27]),
                ],
            });
        }

        // The events.
        const eventFields: Field[] = [];
        const eventText: string[] = [];
        let badConditions = 0;
        for (let i = 0; i < layout.events; i++) {
            const at = layout.eventAt(i);
            const kindNumber = data[at + 13];
            const kind = known(EVENT_KINDS[kindNumber]);
            const d = at + 47;
            const raw: Record<string, number> = { arg0: data[at + 15], arg1: data[at + 14], arg2: data[at + 16], arg3: data[at + 17], arg4: data[at + 18], arg5: u32(at + 8), arg6: u32(d + 1) };
            const arg = (k: string) => {
                if (k === 'coord0') return `(${data[at]}, ${data[at + 4]})`;
                const spec = kind?.args[k as keyof KindSpec['args']];
                return spec ? argText(spec, raw[k], names) : String(raw[k]);
            };
            // What its data holds: a list of units, or a message's number in TEXT.UIB.
            let said = '';
            if (kind?.data === 'UnitList') {
                const counts = new Map<number, number>();
                for (let k = 0; k < Math.min(data[at + 14], 25); k++) counts.set(data[d + k], (counts.get(data[d + k]) ?? 0) + 1);
                said = [...counts].map(([u, c]) => `${c} × ${argText({ name: '', type: 'unit' }, u, names)}`).join(', ');
            } else if (kind?.data === 'Message') {
                const id = u32(d + 21);
                const text = names.texts?.[id];
                said = text !== undefined ? `“${text}” (text ${id})` : `text ${id}${names.texts ? ', past the end of TEXT.UIB' : ''}`;
            }
            const conditions: string[] = [];
            for (let k = 0; k < Math.min(data[at + 12], 12); k++) {
                const c = data[at + 19 + k];
                if (c >= layout.conditions) badConditions++;
                conditions.push(`${data[at + 33 + k] ? 'not ' : ''}C${c}`);
            }
            if (!kind) warnings.push(`Event ${i} is of kind ${kindNumber}, which neither the game nor the community patch has.`);
            // A position (a point) is always shown; Show Message's offset, typed a number, only when it isn't 0.
            const summed = kind ? contents(kind, arg, (k) => (k === 'coord0' ? data[at] | data[at + 4] : raw[k]), said) : '';
            eventText.push(
                `E${i}  ${kind?.name ?? `kind ${kindNumber}`}${summed ? `: ${summed}` : ''}${conditions.length ? `\n      when ${conditions.join(data[at + 46] & 4 ? ' or ' : ' and ')}` : ''}`
            );
            eventFields.push({
                name: `Event ${i}`,
                offset: at,
                length: EVENT_SIZE,
                value: kind?.name ?? `kind ${kindNumber}`,
                children: [
                    field('X', at, 4, Array.from(data.subarray(at, at + 4)).join(', '), 'Up to 4 positions; the first is the event’s.'),
                    field('Y', at + 4, 4, Array.from(data.subarray(at + 4, at + 8)).join(', ')),
                    field('Value', at + 8, 4, u32(at + 8)),
                    field('Conditions', at + 12, 1, data[at + 12]),
                    field('Kind', at + 13, 1, `${kindNumber}: ${kind?.name ?? 'unknown'}`),
                    field('Amount', at + 14, 1, data[at + 14]),
                    field('Side', at + 15, 1, data[at + 15]),
                    field('Argument 2', at + 16, 1, data[at + 16]),
                    field('Argument 3', at + 17, 1, data[at + 17]),
                    field('Argument 4', at + 18, 1, data[at + 18]),
                    field('Its conditions', at + 19, 12, conditions.join(', ') || 'none'),
                    field('Variable flags', at + 31, 2, `0x${(data[at + 31] | (data[at + 32] << 8)).toString(16)}`, 'The community patch’s: which arguments are variables.'),
                    field('Negated', at + 33, 12, 'one byte for each condition: 1 when it must not hold'),
                    field('Filter skip', at + 45, 1, data[at + 45], 'The community patch’s.'),
                    field('Flags', at + 46, 1, `0x${data[at + 46].toString(16)}`, '4: its conditions are joined with “or” (the community patch’s).'),
                    field('Data', d, 25, said || '25 bytes'),
                ],
            });
        }
        if (badConditions) warnings.push(`${badConditions} of the events’ conditions are past the ${layout.conditions} the mission has.`);

        const tileSet = nameAt(data, MIS.tileSet);
        const tileAttributes = nameAt(data, MIS.tileAttributes);
        const timeLimit = view.getInt32(MIS.timeLimit, true);
        const fields: Field[] = [
            field('Tech levels', MIS.tech, 8, Array.from(data.subarray(MIS.tech, MIS.tech + 8)).join(', '), 'One for each side: what it can build.'),
            field('Starting money', MIS.money, 32, Array.from({ length: 8 }, (_, s) => u32(MIS.money + s * 4).toLocaleString('en-US')).join(', ')),
            field('Unknown', MIS.unknown, 40, '', 'D2kEditor doesn’t know what these are for either.'),
            field('Houses', MIS.houses, 8, names.houses.map((h) => HOUSES[h] ?? h).join(', '), 'The house each side plays as.'),
            { name: 'AI', offset: MIS.ai, length: 8 * AI_SIZE, children: sideFields },
            {
                name: 'Allegiances',
                offset: MIS.allegiance,
                length: 64,
                note: 'How each side sees each side: 0 ally, 1 enemy, 2 neutral.',
                children: Array.from({ length: 8 }, (_, s) =>
                    field(`Side ${s}`, MIS.allegiance + s * 8, 8, Array.from(data.subarray(MIS.allegiance + s * 8, MIS.allegiance + s * 8 + 8), (a, t) => `${t}: ${ALLEGIANCE[a] ?? a}`).join(', '))
                ),
            },
            { name: 'Events', offset: MIS.events, length: 64 * EVENT_SIZE, value: `${layout.events} used of 64`, children: eventFields.filter((f) => f.offset < MIS.conditions) },
            {
                name: 'Conditions',
                offset: MIS.conditions,
                length: 48 * CONDITION_SIZE,
                value: `${Math.min(layout.conditions, 48)} used of 48`,
                children: conditionFields.filter((f) => f.offset < MIS.tileSet),
            },
            field('Tile set', MIS.tileSet, 200, tileSet || '(none)', 'The map’s tiles: BLOX*.R8.'),
            field('Tile attributes', MIS.tileAttributes, 200, tileAttributes || '(none)', 'TILEATR*.BIN: what each tile allows.'),
            field('Event count', MIS.counts, 1, data[MIS.counts]),
            field('Condition count', MIS.counts + 1, 1, data[MIS.counts + 1]),
            field('Time limit', MIS.timeLimit, 4, timeLimit < 0 ? 'none' : `${timeLimit.toLocaleString('en-US')} ticks`),
            field('Message data', MIS.messages, 692, '', 'Not described anywhere: D2kEditor keeps it as it is.'),
        ];
        if (layout.extended) {
            fields.push(field('Extended counts', MIS.size, 4, `${layout.events} events, ${layout.conditions} conditions`, 'The community patch’s.'));
            fields.push({
                name: 'More conditions',
                offset: MIS.size + 4,
                length: 208 * CONDITION_SIZE,
                value: `${Math.max(0, layout.conditions - 48)} used of 208`,
                children: conditionFields.filter((f) => f.offset > MIS.size),
            });
            if (layout.events > 64)
                fields.push({ name: 'More events', offset: layout.eventAt(64), length: (layout.events - 64) * EVENT_SIZE, children: eventFields.filter((f) => f.offset > MIS.size) });
        }

        const preview: Preview = {
            kind: 'stack',
            items: [
                {
                    title: 'Sides',
                    preview: {
                        kind: 'table',
                        columns: [
                            { key: 'side', label: 'Side', numeric: true },
                            { key: 'house', label: 'House' },
                            { key: 'tech', label: 'Tech level', numeric: true },
                            { key: 'money', label: 'Money' },
                            { key: 'ai', label: 'AI' },
                            { key: 'allies', label: 'Allies' },
                            { key: 'enemies', label: 'Enemies' },
                        ],
                        groups: ['Sides'],
                        rows: sideRows,
                    },
                },
                { title: 'Script', preview: { kind: 'text', text: [...conditionText, '', ...eventText].join('\n').trim() || 'No events or conditions.' } },
            ],
        };

        return {
            title: 'Mission (Dune 2000)',
            summary: [
                ['Tile set', `${tileSet || 'none named'}${tileAttributes ? `, attributes ${tileAttributes}` : ''}`],
                ['Script', `${layout.events} events, ${layout.conditions} conditions${layout.extended ? ' (the community patch’s longer layout)' : ''}`],
                ['Time limit', timeLimit < 0 ? 'none' : `${timeLimit.toLocaleString('en-US')} ticks`],
                [
                    'AI on',
                    sideRows
                        .filter((r) => r.cells.ai === 'on')
                        .map((r) => `side ${r.cells.side} (${r.cells.house})`)
                        .join(', ') || 'no side',
                ],
            ],
            fields,
            preview,
            links,
            warnings,
        };
    },
};

/** A 200-byte name, NUL-padded. */
function nameAt(data: Uint8Array, at: number): string {
    let s = '';
    for (let i = 0; i < 200 && data[at + i]; i++) s += String.fromCharCode(data[at + i]);
    return s;
}

/** One side's AI block: its named fields, its arrays, and what's between them. */
function aiFields(data: Uint8Array, view: DataView, base: number, n: Names): Field[] {
    const read = (at: number, type: AiType) => (type === 'b' ? data[at] : type === 'd' ? view.getInt32(at, true) : Math.round(view.getFloat32(at, true) * 1000) / 1000);
    const size = (type: AiType) => (type === 'b' ? 1 : 4);
    const out: Field[] = AI_FIELDS.map(([at, type, name]) => field(name, base + at, size(type), read(base + at, type)));
    const label = (per: string, i: number) => {
        if (per === 'building') return n.templates?.buildings[i] ? titleCase(n.templates.buildings[i]) : `building ${i}`;
        if (per === 'unit') return n.templates?.units[i] ? titleCase(n.templates.units[i]) : `unit ${i}`;
        return `side ${i}`;
    };
    for (const a of AI_ARRAYS)
        out.push({
            name: a.name,
            offset: base + a.at,
            length: a.count * a.step,
            value: `one for each ${a.per}`,
            children: Array.from({ length: a.count }, (_, i) => field(label(a.per, i), base + a.at + i * a.step, size(a.type), read(base + a.at + i * a.step, a.type))),
        });
    out.sort((x, y) => x.offset - y.offset);
    return out;
}

export default parser;
