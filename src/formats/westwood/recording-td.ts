import { Bytes, bytesLabel, field } from '../../core/bytes';
import { FieldReader, n, plural } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { Field, FormatParser, TableRow } from '../../core/types';
import { TD_AIRCRAFT, TD_BUILDINGS, TD_HOUSES, TD_INFANTRY, TD_VEHICLES } from './td-types';
import { TD_EVENT_SIZE, TD_RECORDING_HEADER, walkTdRecording, type RecordedFrame } from './sniff';

/**
 * Tiberian Dawn's recorded games (RECORD.BIN, in TRANSIT.MIX): the attract-mode demo the 1995 game played when left
 * alone at the title. A 101-byte header, then a record of every frame, as CONQUER.CPP (Do_Record_Playback) and
 * QUEUE.CPP (Queue_Record) write it, in the source EA released for the Remastered Collection:
 *
 *  - where the view is (Map.DesiredTacticalCoord), how many objects are selected, the sum of their TARGETs (a check the
 *    playback uses to tell whether its own selection still matches), and those TARGETs, 2 bytes each;
 *  - then, except in frame 0 of a network game, the number of events (the player's commands, and the network's own),
 *    and each event: its type, the frame (27 bits), the house ID (4 bits) and an "executed" bit packed in 4 bytes, the
 *    player ID, and 7 bytes of data.
 *
 * The 1995 game's events are 13 bytes; the released source's are larger (it gave the animation event a `Visible`
 * field), so the sizes here are the file's. The code that wrote the header isn't in the released source (it went with
 * attract mode), so only its player name is named. The same goes for animations: the released list has 14 more than
 * the 1995 game's before the move flash, so animations are given by number.
 * The fields' terms are the names in that source (EVENT.H's EventClass).
 */

/** The events (EventClass::EventNames, EVENT.CPP), in plain words. */
const EVENTS = [
    'Nothing',
    'Ally',
    'Order',
    'Stop',
    'Scatter',
    'Self-destruct',
    'Deploy',
    'Place',
    'Options',
    'Game speed',
    'Build',
    'Put on hold',
    'Cancel',
    'Primary factory',
    'Special weapon',
    'Exit',
    'Flash',
    'Repair',
    'Sell',
    'Special options',
    'Frame sync',
    'Message',
    'Response time',
    'Frame info',
    'Archive',
    'Timing',
    'Process time',
];

/** MissionType (DEFINES.H). */
const MISSIONS = [
    'sleep',
    'attack',
    'move',
    'retreat',
    'guard',
    'sticky',
    'enter',
    'capture',
    'harvest',
    'guard area',
    'return',
    'stop',
    'ambush',
    'hunt',
    'timed hunt',
    'unload',
    'sabotage',
    'construction',
    'deconstruction',
    'repair',
    'rescue',
    'missile',
];

/** KindType (TARGET.H): what a TARGET's top 4 bits say it is. */
const KINDS = ['None', 'Cell', 'Unit', 'Infantry', 'Building', 'Terrain', 'Aircraft', 'Template', 'Bullet', 'Animation', 'Trigger', 'Team', 'Team type'];

/** RTTIType (DEFINES.H), for the kinds an event can name. */
const RTTI: Record<number, string> = { 1: 'infantry', 2: 'infantry', 3: 'vehicle', 4: 'vehicle', 5: 'aircraft', 6: 'aircraft', 7: 'building', 8: 'building' };

const TYPES: Record<number, string[]> = { 2: TD_INFANTRY, 4: TD_VEHICLES, 6: TD_AIRCRAFT, 8: TD_BUILDINGS };
const SPECIAL_WEAPONS = ['nothing', 'Ion Cannon', 'Nuclear Strike', 'Airstrike'];

const cell = (c: number) => `(${c & 63}, ${c >> 6})`;
/** A COORDINATE: x in the low 16 bits, y in the high, each in 256ths of a cell. */
const coordinate = (c: number) => `(${(c >>> 8) & 0xff}, ${c >>> 24})`;

/** A TARGET: its kind in the top 4 bits, its number in the other 12 (a cell's number for a cell). */
function target(t: number): string {
    if (t === 0) return 'nothing';
    const kind = t >> 12;
    const value = t & 0xfff;
    if (kind === 1) return `cell ${cell(value)}`;
    return `${KINDS[kind] ?? `kind ${kind}`} ${value}`;
}

const typeName = (rtti: number, id: number) => TYPES[rtti]?.[id] ?? `${RTTI[rtti] ?? `kind ${rtti}`} ${id}`;

/** What an event says, in words; its data is the 7 bytes after its header. */
function describe(type: number, data: Uint8Array): string {
    const b = new Bytes(data);
    const u16 = (at: number) => b.u16(at);
    const i32 = (at: number) => b.view.getInt32(at, true);
    switch (type) {
        case 1:
            return `With ${TD_HOUSES[i32(0)] ?? `house ${i32(0)}`}`;
        case 2: {
            const [whom, mission, to, where] = [u16(0), data[2], u16(3), u16(5)];
            const doing = MISSIONS[mission] ?? `mission ${mission}`;
            return `${target(whom)}: ${doing}${to ? ` ${target(to)}` : ''}${where ? ` to ${target(where)}` : ''}`;
        }
        case 3:
        case 4:
        case 13:
        case 17:
        case 18:
            return target(u16(0));
        case 7: {
            const where = u16(1);
            return `A ${RTTI[data[0]] ?? `kind ${data[0]}`} ${where === 0xffff ? 'out of its factory' : `at ${cell(where)}`}`;
        }
        case 9:
            return `Speed ${i32(0)}`;
        case 10:
            return typeName(data[0], i32(1));
        case 11:
        case 12:
            return `The ${RTTI[data[0]] ?? `kind ${data[0]}`} being built`;
        case 14:
            return `${SPECIAL_WEAPONS[i32(0)] ?? `special weapon ${i32(0)}`} at ${cell(u16(4))}`;
        case 16:
            return `Animation ${data[0]} at ${coordinate(b.u32(2))}, for ${TD_HOUSES[data[1]] ?? `house ${data[1]}`}`;
        case 22:
            return `Run ${data[6]} frame${data[6] === 1 ? '' : 's'} ahead`;
        default:
            return '';
    }
}

const EVENT_NOTES = [
    'Nothing at all.',
    'The player allies with another house, or breaks an alliance.',
    'The player tells one of their units to do something.',
    'The player tells a unit to stop.',
    'The player tells a unit to move out of the way.',
    'The player gives up, and everything they have blows up.',
    'The player tells a unit to unpack, such as an MCV into a construction yard.',
    'The player puts a finished building on the map.',
    'The player opens the options, which pauses the game.',
    'The player changes how fast the game runs.',
    'The player starts something being built.',
    'The player puts what’s being built on hold.',
    'The player cancels what’s being built.',
    'The player picks which factory new units come out of.',
    'The player fires a special weapon.',
    'The player leaves the game.',
    'The game shows a marker on the map, where the player clicked.',
    'The player starts or stops a building being repaired.',
    'The player sells a building.',
    'The player changes the game’s special rules.',
    'Network games: each side checks that it’s at the same frame.',
    'Network games: a message to the other players.',
    'Network games: how long to wait between a command and its effect.',
    'Network games: a check that both sides’ games are still alike.',
    'The player tells a unit what to go after next.',
    'Network games: how fast each side can run.',
    'Network games: how long each side takes for a frame.',
];

/** An event's own data, value by value: what its type has in the 7 bytes, and what's left of them. */
function eventData(r: FieldReader, type: number): void {
    const end = r.at + 7;
    const what = (name: string, term: string, note: string) => r.u16(name, term, { show: target, note: `${note} The top 4 bits say what kind of thing it is, and the rest its number.` });
    const kind = () => r.u8('Kind', 'Type', { show: (v) => RTTI[v] ?? `kind ${v}`, note: 'What sort of thing it is.' });
    const spot = (name: string, term: string, note: string, none?: string) => r.u16(name, term, { show: (v) => (none && v === 0xffff ? none : `Cell ${cell(v)}`), note });
    switch (type) {
        case 1:
            r.i32('House', 'Value', { show: (v) => TD_HOUSES[v] ?? `house ${v}`, note: 'Which house to ally with.' });
            break;
        case 2:
            what('Unit', 'Whom', 'The unit that’s told what to do.');
            r.u8('Order', 'Mission', { show: (v) => MISSIONS[v] ?? `mission ${v}`, note: 'What it’s told to do.' });
            what('Target', 'Target', 'What to do it to.');
            what('Destination', 'Destination', 'Where to go.');
            break;
        case 3:
        case 4:
        case 13:
        case 17:
        case 18:
            what('What', 'Whom', 'The unit or building it’s about.');
            break;
        case 7:
            kind();
            spot('Place', 'Cell', 'Where its top left corner goes.', 'Out of its factory');
            break;
        case 9:
            r.i32('Speed', 'Value', { note: 'The new speed.' });
            break;
        case 10:
            kind();
            r.i32('Type', 'ID', { show: (v) => typeName(r.u8At(r.at - 1), v), note: 'Which one of that kind to build.' });
            break;
        case 11:
        case 12:
            kind();
            break;
        case 14:
            r.i32('Weapon', 'ID', { show: (v) => SPECIAL_WEAPONS[v] ?? `special weapon ${v}`, note: 'Which weapon to fire.' });
            spot('Place', 'Cell', 'Where to fire it.');
            break;
        case 16:
            r.u8('Animation', 'What', { note: 'Which marker to show, by its number in the game’s list.' });
            r.u8('House', 'Owner', { show: (v) => TD_HOUSES[v] ?? `house ${v}`, note: 'Whose click it was.' });
            r.u32('Place', 'Where', { show: (v) => `Cell ${coordinate(v)}`, note: 'Where on the map. It’s stored in 256ths of a cell, across and then down.' });
            break;
        case 20:
        case 22:
        case 23:
            r.u32('Check', 'CRC', { hex: true, note: 'A number worked out from the whole state of the game. If two players’ differ, their games have gone separate ways.' });
            r.u16('Commands', 'CommandCount', { note: 'How many commands this player has sent so far, so that a lost one is noticed.' });
            r.u8('Delay', 'Delay', { show: (v) => plural(v, 'frame'), note: 'How long passes between a command and its effect, so it can reach every player in time.' });
            break;
        case 24:
            what('Unit', 'Whom', 'The unit that’s told.');
            what('Place', 'Where', 'What to remember for later.');
            break;
        case 25:
            r.u16('Frames per second', 'DesiredFrameRate', { note: 'How fast every player’s game is to run.' });
            r.u16('Delay', 'MaxAhead', { show: (v) => plural(v, 'frame'), note: 'How long passes between a command and its effect, so it can reach every player in time.' });
            break;
        case 26:
            r.u16('Time taken', 'AverageTicks', { note: 'How long this player’s computer needs for a frame, on average, in ticks.' });
            break;
        case 19:
            r.bytes('Options', 'Data', 7, 'The special rules, each on or off. They aren’t broken down here.');
            break;
    }
    if (r.at < end) r.bytes('Not used', undefined, end - r.at, 'Every event has 7 bytes for its data, and this kind needs fewer. What’s here means nothing.');
}

/** Each frame's fields: the view, the selection and its check, and the events. */
function frameFields(data: Uint8Array, f: RecordedFrame): Field[] {
    const r = new FieldReader(data, f.start);
    r.u32('View', 'DesiredTacticalCoord', { show: coordinate, note: 'The cell at the view’s top left. It’s stored in 256ths of a cell, across and then down.' });
    r.u32('Selected', 'count', { note: 'How many units or buildings the player has selected.' });
    r.u32('Selection check', 'sum', { note: 'The sum of the selected objects; playback reselects them when its own selection adds up to something else.' });
    if (f.selected.length)
        r.group(
            'Selected objects',
            undefined,
            () => {
                const list = new Listed('More of them', undefined, { fields: 500, files: 500 });
                f.selected.forEach((t, i) =>
                    list.add(
                        field(`Object ${i + 1}`, f.start + 12 + i * 2, 2, target(t), 'One thing the player has selected. The top 4 bits say what kind it is, and the rest its number.', 'TARGET', t),
                        () => []
                    )
                );
                r.fields.push(...list.fields);
                r.at += f.selected.length * 2;
                const said = f.selected.slice(0, 12).map(target).join(', ');
                return f.selected.length > 12 ? `${said} and ${n(f.selected.length - 12)} more` : said;
            },
            'What the player has selected, so playback can select the same.'
        );
    if (f.eventsAt >= 0) {
        r.at = f.eventsAt;
        r.group(
            'Events',
            undefined,
            () => {
                r.u32('Count', 'count', { note: 'How many events there are in this frame.' });
                for (let i = 0; i < f.events; i++) {
                    const type = r.u8At(r.at);
                    r.group(
                        EVENTS[type],
                        'EventClass',
                        () => {
                            const said = describe(type, data.subarray(r.at + 6, r.at + TD_EVENT_SIZE));
                            r.u8('Type', 'Type', { show: (v) => `${v}: ${EVENTS[v]}`, note: 'What happens.' });
                            r.bits(
                                'When and who',
                                undefined,
                                4,
                                [
                                    [0, 27, 'Frame', 'Frame', 'The frame it takes effect in.'],
                                    [27, 4, 'House', 'ID', 'Which house gave the command.', (v) => TD_HOUSES[v] ?? `House ${v}`],
                                    [31, 1, 'Done', 'IsExecuted', 'The game has already carried it out.'],
                                ],
                                'When it takes effect, and who did it.',
                                (v) => `Frame ${n(v & 0x7ffffff)}, house ${(v >>> 27) & 15}${v >>> 31 ? ', executed' : ''}`
                            );
                            r.u8('Player ID', 'MPlayerID', { note: 'Which player it’s from: their color in the high 4 bits, and the side they play as in the low 4.' });
                            r.group('Data', 'Data', () => (eventData(r, type), said || undefined), 'What the event needs to know, which depends on its type.');
                            return said || undefined;
                        },
                        EVENT_NOTES[type]
                    );
                }
                return n(f.events);
            },
            'What happens in this frame: the player’s commands, and the network’s own.'
        );
    }
    return r.fields;
}

/** No more fields than this are listed; long stretches where nothing changes are one each. */
const MAX_LISTED = 20_000;

const parser: FormatParser = {
    parse(data) {
        const frames: RecordedFrame[] = [];
        const walk = walkTdRecording(data, (f) => frames.push(f));
        if (!frames.length) throw new Error(`Not a TD recording: ${walk.problem ?? 'it has no frames.'}`);
        const warnings: string[] = [];
        if (walk.problem) warnings.push(`${walk.problem} The recording stops being readable there; the rest isn't read.`);
        if (!walk.events) warnings.push('No frame has an event: nothing was done while it was recorded.');

        const nameBytes = data.subarray(6, 18);
        const name = new TextDecoder('latin1').decode(nameBytes.subarray(0, nameBytes.indexOf(0) < 0 ? 12 : nameBytes.indexOf(0)));
        const header: Field = {
            ...field('Header', 0, TD_RECORDING_HEADER, bytesLabel(TD_RECORDING_HEADER), 'Who was playing, and the settings to play it back with.'),
            children: [
                field('Unknown', 0, 6, bytesLabel(6), 'What it’s for isn’t known, as the code that wrote it was never released.'),
                field('Player name', 6, 12, name, 'Who was playing: the name typed for a network game, ending with a 0.'),
                field(
                    'Unknown',
                    18,
                    TD_RECORDING_HEADER - 18,
                    bytesLabel(TD_RECORDING_HEADER - 18),
                    'Settings the game kept to play the recording back. The code that wrote them was never released, so they aren’t named.'
                ),
            ],
        };

        // A frame where nothing happens and nothing changes joins the stretch before it.
        const fields: Field[] = [header];
        const rows: TableRow[] = [];
        const counts = new Map<number, number>();
        let quiet: { from: RecordedFrame; to: RecordedFrame } | null = null;
        const flush = () => {
            if (!quiet) return;
            const { from, to } = quiet;
            const span = to.index - from.index + 1;
            fields.push({
                name: span === 1 ? `Frame ${from.index.toLocaleString('en-US')}` : `Frames ${from.index.toLocaleString('en-US')} to ${to.index.toLocaleString('en-US')}`,
                offset: from.start,
                length: to.end - from.start,
                value: span === 1 ? 'no commands' : `${span.toLocaleString('en-US')} frames`,
                note: `No commands are given, and the view stays at ${coordinate(from.view)}${from.selected.length ? `, with ${from.selected.length.toLocaleString('en-US')} selected` : ''}.`,
            });
            quiet = null;
        };
        let previous: RecordedFrame | null = null;
        for (const f of frames) {
            for (let i = 0; i < f.events; i++) {
                const at = f.eventsAt + 4 + i * TD_EVENT_SIZE;
                counts.set(data[at], (counts.get(data[at]) ?? 0) + 1);
                rows.push({ group: EVENTS[data[at]], cells: { frame: f.index.toLocaleString('en-US'), event: EVENTS[data[at]], details: describe(data[at], data.subarray(at + 6, at + 13)) } });
            }
            const same = previous && !f.events && f.view === previous.view && f.selected.length === previous.selected.length && f.selected.every((t, i) => t === previous!.selected[i]);
            previous = f;
            if (same && quiet) {
                quiet.to = f;
                continue;
            }
            flush();
            if (!f.events) {
                quiet = { from: f, to: f };
                continue;
            }
            if (fields.length >= MAX_LISTED) break;
            fields.push({
                name: `Frame ${f.index.toLocaleString('en-US')}`,
                offset: f.start,
                length: f.end - f.start,
                value: `${f.events.toLocaleString('en-US')} event${f.events === 1 ? '' : 's'}`,
                note: 'One step of the game: what the player saw and had selected, and what happened.',
                children: frameFields(data, f),
            });
        }
        flush();
        const listedEnd = fields.length > 1 ? fields[fields.length - 1].offset + fields[fields.length - 1].length : TD_RECORDING_HEADER;
        if (listedEnd < walk.end)
            fields.push({
                name: 'More frames',
                offset: listedEnd,
                length: walk.end - listedEnd,
                value: bytesLabel(walk.end - listedEnd),
                note: `Only the first ${MAX_LISTED.toLocaleString('en-US')} parts are listed.`,
            });

        const groups = [...counts.keys()].sort((x, y) => x - y).map((t) => EVENTS[t]);
        const byKind = [...counts]
            .sort((x, y) => y[1] - x[1])
            .map(([t, n]) => `${EVENTS[t]} ${n.toLocaleString('en-US')}`)
            .join(', ');
        return {
            title: 'Recorded game (TD)',
            summary: [
                ['Player', name || '(none)'],
                ['Frames', walk.frames.toLocaleString('en-US')],
                ['Events', walk.events ? `${walk.events.toLocaleString('en-US')}: ${byKind}` : 'None'],
                ['Frames with a selection', frames.filter((f) => f.selected.length).length.toLocaleString('en-US')],
            ],
            fields,
            end: walk.end,
            preview: rows.length
                ? {
                      kind: 'table',
                      columns: [
                          { key: 'frame', label: 'Frame', numeric: true },
                          { key: 'event', label: 'Event' },
                          { key: 'details', label: 'Details' },
                      ],
                      groups,
                      rows,
                  }
                : undefined,
            warnings,
        };
    },
};

export default parser;
