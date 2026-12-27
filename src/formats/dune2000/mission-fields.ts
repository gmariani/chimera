import { FieldReader, n, numberText, plural, type BitPart } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { AI_ARRAYS, AI_SIZE, AI_VALUES, type AiArray, type AiGroup, type AiType, type AiUnit, type AiValue } from './mission-ai';
import { ARG_NOTES, CONDITION_KINDS, CONDITION_NOTES, EVENT_KINDS, EVENT_NOTES, VALUE_OPERATIONS, type ArgSpec, type KindSpec } from './mission-kinds';
import { CONDITION_SIZE, EVENT_SIZE, MIS, type MissionLayout } from './mission-sniff';
import { HOUSES, named, ticks } from './parts';
import { titleCase, type TemplateNames } from './templates-layout';

/** What names the numbers: Templates.bin for units and buildings, TEXT.UIB for messages, SAMPLES.UIB for sounds. */
export interface MissionNames {
    templates: TemplateNames | null;
    texts: string[] | null;
    sounds: string[] | null;
    houses: number[];
}

/** A kind, unless it's one of D2kEditor's empty slots (named “#58”, and so on). */
export const known = (kind: KindSpec | undefined) => (kind && !/^#\d+$/.test(kind.name) ? kind : undefined);
const sideName = (side: number, names: MissionNames) => (side < 8 ? `side ${side} (${HOUSES[names.houses[side]] ?? `house ${names.houses[side]}`})` : `side ${side}`);

/** An argument as words. */
export function argText(spec: ArgSpec, v: number, names: MissionNames, float?: number): string {
    switch (spec.type) {
        case 'side':
            return sideName(v, names);
        case 'bool':
            return v ? 'yes' : 'no';
        case 'list':
            return spec.values?.[v] ?? String(v);
        case 'operation':
            return VALUE_OPERATIONS[v] ?? `operation ${v}`;
        case 'unit':
            return names.templates?.units[v] !== undefined ? titleCase(names.templates.units[v]) : `unit ${v}`;
        case 'building':
            return names.templates?.buildings[v] !== undefined ? titleCase(names.templates.buildings[v]) : `building ${v}`;
        case 'sound':
            return names.sounds?.[v] !== undefined ? `${names.sounds[v]} (${v})` : `sound ${v}`;
        case 'condition':
            return `condition ${v}`;
        case 'float':
            return float !== undefined ? String(Math.round(float * 1000) / 1000) : String(v);
        default:
            return v.toLocaleString('en-US');
    }
}

/** What an event or condition comes to in words, for its field: what it does, and (an event) when. */
export interface Told {
    what: string;
    when?: string;
}

const ALLEGIANCE = { 0: 'Ally', 1: 'Enemy', 2: 'Neutral' };
const sentence = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const PATCH_KIND = 'One of the community patch’s: the original game doesn’t have it.';
/** The arguments that are a length of time, in game ticks. */
const IN_TICKS = new Set(['Duration', 'Delay', 'Build rate', 'Attack rate', 'Time', 'Start delay', 'Next delay', 'Min delay', 'Max delay', 'Ticks']);
const NOT_USED = 'This kind doesn’t use it.';

/** Which of an event's or condition's arguments are variables, in the community patch's games. */
const VARIABLES = 'Which of its numbers name a variable rather than being the value, a bit each. The community patch’s: always 0 in the game’s own missions.';
const EVENT_FLAGS: BitPart[] = [
    [0, 1, 'Only once', undefined, 'It blocks itself once it has happened.'],
    [1, 1, 'Blocked', undefined, 'It doesn’t happen until another event unblocks it.'],
    [2, 1, 'Any condition', undefined, 'One of its conditions is enough. Otherwise all must hold.'],
    [3, 3, 'Filter', undefined, 'How its filter picks among what it finds.'],
    [6, 1, 'Bookmark', undefined, 'Marked in D2kEditor, for the person making the mission to find.'],
];

/** Every part of a mission, as fields. */
export function missionFields(data: Uint8Array, layout: MissionLayout, names: MissionNames, conditions: Told[], events: Told[]): Field[] {
    const r = new FieldReader(data, 0);
    const side = (s: number) => sentence(sideName(s, names));
    const bySide = (name: string, term: string, note: string, read: (s: number) => void) =>
        r.group(
            name,
            term,
            () => {
                for (let s = 0; s < 8; s++) read(s);
                return '8 sides';
            },
            note
        );
    const kindName = (list: KindSpec[], v: number) => known(list[v])?.name ?? 'Unknown kind';
    /** Bytes the format gives no meaning: zeros in the game's own missions. */
    const blank = (name: string, term: string | undefined, size: number, zeros: string, used: string) => r.bytes(name, term, size, data.subarray(r.at, r.at + size).some((b) => b) ? used : zeros);

    /** An argument by what its kind calls it; its number as it is when the kind doesn't use it. */
    const argument = (kind: KindSpec | undefined, key: keyof KindSpec['args'], size: 1 | 4, term: string) => {
        const spec = kind?.args[key];
        const spelled = kind && Object.keys(kind.args).length;
        const note = spec ? ARG_NOTES[spec.name] : spelled || !kind ? NOT_USED : 'What it means depends on the kind.';
        const show = spec ? (v: number) => (IN_TICKS.has(spec.name) ? ticks(v) : sentence(argText(spec, v, names))) : undefined;
        (size === 1 ? r.u8 : r.u32).call(r, spec?.name ?? (spelled ? 'Not used' : `Argument ${Number(key.slice(3)) + 1}`), term, { show, note });
    };
    /** The first place is the event's; the others are for kinds that need more. All zeros together, when it doesn't use them. */
    const places = (kind: KindSpec | undefined, term: string, count: number, way: string) => {
        const name = `Places, ${way}`;
        const spec = kind?.args.coord0;
        const spelled = kind && Object.keys(kind.args).length > 0;
        if (!spec && spelled && !data.subarray(r.at, r.at + count).some((b) => b)) {
            r.bytes(name, term, count, NOT_USED);
            return;
        }
        r.group(
            name,
            term,
            () => {
                const at = r.at;
                const [from, edge] = way === 'across' ? ['right', 'left'] : ['down', 'top'];
                const where = `How far ${from} it is on the map, in cells from the ${edge} edge.`;
                const note = !spec ? (spelled ? NOT_USED : where) : spec.type === 'point' ? where : `How far ${from} the message is moved from its place on the screen.`;
                r.u8(spec?.name ?? 'Place 1', `${term}[0]`, { note });
                if (data.subarray(r.at, at + count).some((b) => b))
                    for (let i = 1; i < count; i++) r.u8(`Place ${i + 1}`, `${term}[${i}]`, { note: 'Another place, for the community patch’s kinds that need more than one.' });
                else r.bytes('More places', undefined, count - 1, 'Room for more places, for the community patch’s kinds that need them. All zeros here.');
                return n(data[at]);
            },
            `Where it happens: how far ${way}.`
        );
    };

    const condition = (i: number) => {
        const at = r.at;
        const kindNumber = data[at + 25];
        const kind = known(CONDITION_KINDS[kindNumber]);
        const f = r.group(
            `Condition ${i}`,
            `condition_data[${i}]`,
            () => {
                argument(kind, 'arg4', 4, 'val2');
                argument(kind, 'arg3', 4, 'val1');
                argument(kind, 'arg5', 4, 'value');
                places(kind, 'coord_x', 2, 'across');
                r.u8('Places that are variables', 'coord_var_flags', { hex: true, note: VARIABLES });
                r.u8('Arguments that are variables', 'arg_var_flags', { hex: true, note: VARIABLES });
                places(kind, 'coord_y', 2, 'down');
                r.u8('Unused', 'unused1', { note: 'Always 0.' });
                r.u8('Unused', 'unused2', { note: 'Always 0.' });
                const spec = kind?.args.arg6;
                if (spec && spec.type !== 'float') argument(kind, 'arg6', 4, 'float_val');
                else r.f32(spec?.name ?? 'Fraction', 'float_val', { note: spec ? ARG_NOTES[spec.name] : NOT_USED });
                argument(kind, 'arg0', 1, 'side');
                r.u8('Kind', 'condition_type', {
                    show: (v) => `${kindName(CONDITION_KINDS, v)} (${v})`,
                    note: CONDITION_NOTES[kindNumber] ?? (kind ? PATCH_KIND : 'Neither the game nor the community patch has this kind.'),
                });
                argument(kind, 'arg1', 1, 'arg1');
                argument(kind, 'arg2', 1, 'arg2');
                return kindName(CONDITION_KINDS, kindNumber);
            },
            CONDITION_NOTES[kindNumber] ?? PATCH_KIND
        )!;
        if (conditions[i]?.what) f.facts = [['Holds when', conditions[i].what]];
    };

    const event = (i: number) => {
        const at = r.at;
        const kindNumber = data[at + 13];
        const kind = known(EVENT_KINDS[kindNumber]);
        const f = r.group(
            `Event ${n(i)}`,
            `event_data[${i}]`,
            () => {
                places(kind, 'coord_x', 4, 'across');
                places(kind, 'coord_y', 4, 'down');
                argument(kind, 'arg5', 4, 'value');
                const used = Math.min(r.u8('Conditions it has', 'num_conditions', { note: 'How many conditions it waits for: up to 12. With none, it happens at once.' }), 12);
                r.u8('Kind', 'event_type', {
                    show: (v) => `${kindName(EVENT_KINDS, v)} (${v})`,
                    note: EVENT_NOTES[kindNumber] ?? (kind ? PATCH_KIND : 'Neither the game nor the community patch has this kind.'),
                });
                argument(kind, 'arg1', 1, 'amount');
                argument(kind, 'arg0', 1, 'side');
                argument(kind, 'arg2', 1, 'arg2');
                argument(kind, 'arg3', 1, 'arg3');
                argument(kind, 'arg4', 1, 'arg4');
                const slots = (name: string, term: string, note: string, each: string, show: (v: number) => string) =>
                    r.group(
                        name,
                        term,
                        () => {
                            for (let k = 0; k < used; k++) r.u8(`Condition ${k + 1}`, `${term}[${k}]`, { show, note: each });
                            r.bytes('Unused', undefined, 12 - used, 'Room for more conditions.');
                            return used ? plural(used, 'condition') : 'None';
                        },
                        note
                    );
                slots(
                    'Which conditions',
                    'condition_index',
                    'The conditions it waits for, by their numbers. All must hold, unless its flags say one is enough.',
                    'One of the mission’s conditions, counted from 0.',
                    (v) => (v < layout.conditions ? `${kindName(CONDITION_KINDS, data[layout.conditionAt(v) + 25])} (${v})` : `${v}, which the mission doesn’t have`)
                );
                r.u8('Places that are variables', 'coord_var_flags', { hex: true, note: VARIABLES });
                r.u8('Arguments that are variables', 'arg_var_flags', { hex: true, note: VARIABLES });
                slots('Turned around', 'condition_not', 'For each of its conditions, whether it’s the other way around.', 'Whether the event happens when the condition doesn’t hold.', (v) =>
                    v ? 'Must not hold' : 'Must hold'
                );
                r.u8('Filter skips', 'filter_skip', { note: 'How many of the things its filter finds are passed over. The community patch’s.' });
                r.bits('Flags', 'event_flags', 1, EVENT_FLAGS, 'How it runs, a bit each. The community patch’s: always 0 in the game’s own missions.');
                eventData(kind, data[at + 14]);
                return kindName(EVENT_KINDS, kindNumber);
            },
            EVENT_NOTES[kindNumber] ?? PATCH_KIND
        )!;
        f.facts = [...(events[i]?.what ? ([['What happens', events[i].what]] as [string, string][]) : []), ['When', events[i]?.when || 'At once: it has no conditions']];
    };
    /** An event's last 25 bytes: the units it brings, its message, or room it doesn't use. */
    const eventData = (kind: KindSpec | undefined, amount: number) => {
        if (kind?.data === 'UnitList')
            r.group(
                'Units',
                'data',
                () => {
                    const used = Math.min(amount, 25);
                    for (let k = 0; k < used; k++)
                        r.u8(`Unit ${k + 1}`, `data[${k}]`, {
                            show: (v) => named(v, names.templates?.units[v] && titleCase(names.templates.units[v]), 'Unit'),
                            note: 'A unit of Templates.bin, counted from 0.',
                        });
                    blank('Unused', undefined, 25 - used, 'Room for more units.', 'Past the units counted, though it isn’t empty.');
                    return plural(used, 'unit');
                },
                'The units it brings, a byte each: up to 25.'
            );
        else if (kind?.data === 'Message')
            r.group(
                'Message',
                'data',
                () => {
                    blank('Unused', undefined, 21, 'All zeros in the game’s own missions.', 'The community patch keeps the sound to play with the message here.');
                    r.u32('Text', undefined, {
                        show: (v) => (names.texts?.[v] !== undefined ? `“${names.texts[v]}” (${n(v)})` : `Text ${n(v)}`),
                        note: 'What it says: an entry of TEXT.UIB, counted from 0.',
                    });
                },
                'The message to show.'
            );
        else blank('Data', 'data', 25, 'This kind has no more to say.', 'More about what it does. What it holds depends on the kind.');
    };

    /** Slots from the first `count`, and the room after them. */
    const slots = (from: number, to: number, count: number, size: number, what: string, read: (i: number) => void) => {
        for (let i = from; i < Math.min(count, to); i++) read(i);
        const left = Math.max(from, Math.min(count, to));
        blank(left === to - 1 ? `Unused ${left}` : `Unused ${left}–${to - 1}`, undefined, (to - left) * size, `Room for more ${what}.`, `Past the ${what} the mission counts, though it isn’t empty.`);
    };

    bySide('Tech levels', 'tech_level', 'How far each side has come: what it can build. Units and buildings say which level they need, in Templates.bin.', (s) =>
        r.u8(side(s), `tech_level[${s}]`, { note: 'This side’s tech level when the mission starts.' })
    );
    bySide('Starting money', 'starting_money', 'What each side has to spend when the mission starts.', (s) =>
        r.u32(side(s), `starting_money[${s}]`, { show: (v) => plural(v, 'credit'), note: 'This side’s money when the mission starts.' })
    );
    blank('Unknown', 'unknown1', MIS.houses - r.at, 'Not described anywhere. All zeros in the game’s own missions.', 'Not described anywhere, though it isn’t empty here.');
    bySide('Houses', 'house_id', 'Which house each side plays as. Two sides can be of the same house.', (s) =>
        r.pick(`Side ${s}`, `house_id[${s}]`, 1, Object.fromEntries(HOUSES.entries()), 'The house whose units, buildings and color this side has.')
    );
    bySide('How the computer plays', 'ai_segments', 'For each side, how it’s played when the computer plays it. 7,608 bytes each.', (s) =>
        r.group(
            side(s),
            `ai_segments[${s}]`,
            () => {
                const on = data[r.at + 1];
                readAi(r, names);
                return on ? 'On' : 'Off';
            },
            'When and how strongly it attacks, what it builds and what it does with its money.'
        )
    );
    bySide('Allegiances', 'allegiance', 'How each side sees each of the others. They needn’t agree: one can attack another that takes it for a friend.', (s) =>
        r.group(
            side(s),
            `allegiance[${s}]`,
            () => {
                const enemies = [...data.subarray(r.at, r.at + 8).entries()].filter(([t, a]) => a === 1 && t !== s).map(([t]) => t);
                for (let t = 0; t < 8; t++) r.pick(side(t), `allegiance[${s}, ${t}]`, 1, ALLEGIANCE, s === t ? 'How the side sees itself.' : 'How the first side treats this one.');
                return enemies.length ? `Enemies: ${enemies.map((t) => `side ${t}`).join(', ')}` : 'No enemies';
            },
            'How this side sees each side.'
        )
    );
    r.group(
        'Events',
        'event_data',
        () => {
            slots(0, 64, layout.events, EVENT_SIZE, 'events', event);
            return `${Math.min(layout.events, 64)} of 64 used`;
        },
        'What happens in the mission, and when: each event waits for its conditions. Together with them, it’s the mission’s script.'
    );
    r.group(
        'Conditions',
        'condition_data',
        () => {
            slots(0, 48, layout.conditions, CONDITION_SIZE, 'conditions', condition);
            return `${Math.min(layout.conditions, 48)} of 48 used`;
        },
        'What the events wait for: a time, a building lost, a flag another event sets.'
    );
    r.fixed('Tile set', 'tileset_name', 200, 'The pictures the map is drawn with: a .R8 file of the game’s DATA. 200 characters, filled out with zeros.');
    r.fixed('Tile attributes', 'tileatr_name', 200, 'What each of those tiles allows: a TILEATR file of the game’s DATA\\BIN. 200 characters, filled out with zeros.');
    r.u8('Events used', 'num_events', { note: 'How many of the 64 events there are.' });
    r.u8('Conditions used', 'num_conditions', { note: 'How many of the 48 conditions there are.' });
    r.i32('Time limit', 'time_limit', { show: (v) => (v < 0 ? 'None' : ticks(v)), note: 'How long the mission can last. -1 is as long as it takes.' });
    blank('Unknown', 'message_data', MIS.size - r.at, 'Not described anywhere. All zeros in the game’s own missions.', 'Not described anywhere, though it isn’t empty here.');
    if (layout.extended) {
        r.u16('Events in all', undefined, { note: 'How many events there are, counting those after the original layout. The community patch’s.' });
        r.u16('Conditions in all', undefined, { note: 'How many conditions there are, counting those after the original layout. The community patch’s.' });
        r.group(
            'More conditions',
            undefined,
            () => {
                slots(48, 256, layout.conditions, CONDITION_SIZE, 'conditions', condition);
                return `${Math.max(0, layout.conditions - 48)} of 208 used`;
            },
            'The conditions past the first 48. The community patch’s: the original game doesn’t read them.'
        );
        if (layout.events > 64)
            r.group(
                'More events',
                undefined,
                () => {
                    const shown = Math.min(layout.events, MOST_EVENTS);
                    for (let i = 64; i < shown; i++) event(i);
                    r.bytes('Further events', undefined, (layout.events - shown) * EVENT_SIZE, `${n(layout.events - shown)} more, not listed one by one here.`);
                    return `${n(layout.events - 64)} more`;
                },
                'The events past the first 64. The community patch’s: the original game doesn’t read them.'
            );
    }
    return r.fields;
}
/** Events listed part by part, at most. */
const MOST_EVENTS = 1000;

const SHOW: Record<AiUnit, (v: number) => string> = {
    ticks,
    credits: (v) => plural(v, 'credit'),
    percent: (v) => `${n(v)}%`,
    share: (v) => `${numberText(Number((v * 100).toPrecision(4)))}%`,
    yes: (v) => (v ? 'Yes' : 'No'),
};

/** Where the block has how many of its areas to defend are used. */
const AREAS = 7505;

/** One side's AI block: its values in order, its arrays, and what's between them. */
function readAi(r: FieldReader, names: MissionNames): void {
    const base = r.at;
    const upTo = (at: number) => {
        const size = base + at - r.at;
        if (size > 0) r.bytes('Unknown', undefined, size, r.data.subarray(r.at, r.at + size).some((b) => b) ? 'Not described anywhere, though it isn’t empty.' : 'Not described anywhere. All zeros.');
    };
    const value = (type: AiType, name: string, term: string | undefined, note: string, unit?: AiUnit) => {
        const shown = { note, show: unit && SHOW[unit] };
        if (type === 'b') r.u8(name, term, shown);
        else if (type === 'd') r.i32(name, term, shown);
        else r.f32(name, term, shown);
    };
    const one = ([at, type, term, name, note, unit]: AiValue) => {
        upTo(at);
        value(type, name, term, note, unit);
    };
    const label = (per: AiArray['per'], i: number) => {
        if (per === 'side') return sentence(sideName(i, names));
        const list = per === 'building' ? names.templates?.buildings : names.templates?.units;
        return list?.[i] ? titleCase(list[i]) : `${sentence(per)} ${i}`;
    };
    /** What a list's values come to: the one they all are, or how many there are. */
    const alike = () => {
        const values = new Set(r.fields.map((f) => f.value));
        return values.size === 1 ? `All ${[...values][0]}` : plural(values.size, 'different value');
    };
    const place = (x: AiValue | AiGroup | AiArray) => (Array.isArray(x) ? x[0] : 'values' in x ? x.values[0][0] : x.at);
    for (const x of [...AI_VALUES, ...AI_ARRAYS].sort((a, b) => place(a) - place(b))) {
        upTo(place(x));
        if (Array.isArray(x)) one(x);
        else if ('values' in x)
            r.group(
                x.name,
                undefined,
                () => {
                    x.values.forEach(one);
                    if (x.area === undefined) return alike();
                    const [left, right, top, bottom] = r.data.subarray(base + place(x), base + place(x) + 4);
                    return x.area < r.data[base + AREAS] ? `(${left}, ${top}) to (${right}, ${bottom})` : 'Not used';
                },
                x.note
            );
        else
            r.group(
                x.name,
                x.term,
                () => {
                    for (let i = 0; i < x.count; i++) value(x.type, label(x.per, i), `${x.term}[${i}]`, x.each, x.unit);
                    return alike();
                },
                x.note
            );
    }
    upTo(AI_SIZE);
}
