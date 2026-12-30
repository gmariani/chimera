import { bytesLabel, field } from '../core/bytes';
import { glimpse, n, plural } from '../core/field-reader';
import { Listed } from '../core/listed';
import type { Field } from '../core/types';
import type { Ini } from './ini-sections';

/**
 * An INI file's lines as fields: each section's settings, comments and blank
 * lines; and, in a Westwood game's mission, what a section is for and what
 * each value in its lists says. The lists are read as the games read them:
 *
 * - Tiberian Dawn and Red Alert: UNIT.CPP, INFANTRY.CPP, BUILDING.CPP,
 *   SMUDGE.CPP, BASE.CPP and TRIGGER.CPP, in the source EA released.
 * - Dune II: OpenDUNE's src/scenario.c (facts only).
 * - Tiberian Sun and Red Alert 2: worked out from their maps, with ModEnc's
 *   names (https://modenc.renegadeprojects.com). Their infantry's animations
 *   as the comments in the games' own art.ini explain them; what the fourth
 *   value is, and RA2's animations, from ModEnc's Infantry_Animation_Sequences.
 */

export type IniGame = 'dune2' | 'td' | 'ra' | 'ts' | null;

/** One value in a list with commas between them. */
type Part = [name: string, note: string, show?: (v: string) => string];
interface Guide {
    note: string;
    /** What each line is, and what its value's parts are. */
    line?: string;
    key?: string;
    parts?: Part[];
    /** What one line is, when its name decides that; the rest of the guide otherwise. */
    lineOf?: (name: string, value: string) => { line: string; parts?: Part[] } | undefined;
}

const DIRECTIONS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
const facing = (v: string) => (/^\d+$/.test(v) ? `${v} (${DIRECTIONS[Math.round(Number(v) / 32) % 8]})` : v);
const health = (v: string) => (/^\d+$/.test(v) ? `${v} (${n(Math.round((Number(v) / 256) * 100))}%)` : v);
/** A cell's number as its place across and down, on a map this wide. */
const cellOf = (width: number) => (v: string) => (/^\d+$/.test(v) ? `${v} (${Number(v) % width} across, ${Math.floor(Number(v) / width)} down)` : v);

const HOUSE: Part = ['Side', 'Whose it is.'];
const TYPE: Part = ['Type', 'What it is, by the game’s own name for it.'];
const HEALTH: Part = ['Health', 'How whole it is, where 256 is all of it.', health];
const FACING: Part = ['Facing', 'Which way it points, clockwise from north, where 256 is all the way round.', facing];
const ORDER: Part = ['Order', 'What it’s doing when the mission starts.'];
const TRIGGER: Part = ['Trigger', 'The trigger that watches it, or None.'];
const SPOT: Part = ['Spot', 'Which of the cell’s five places it stands in: 0 is the middle.'];

/** What each section of a TD or RA mission is for, by its name in upper case. */
function classic(game: 'td' | 'ra'): Record<string, Guide> {
    const width = game === 'td' ? 64 : 128;
    const CELL: Part = ['Cell', `Where it is, counted along the rows of a map ${width} cells wide.`, cellOf(width)];
    const place = `The line’s name is the cell, counted along the rows of a map ${width} cells wide.`;
    return {
        BASIC: { note: 'The mission itself: its name, its movies and its rules.' },
        MAP: { note: 'Which part of the map is played on, and what the land looks like.' },
        BRIEFING: { note: 'What the player is told before the mission, a line at a time.' },
        WAYPOINTS: {
            note: 'Numbered places that the mission’s scripts use. On a multiplayer map, the first eight are where the players start.',
            line: 'One numbered place, and its cell.',
            parts: [CELL],
        },
        CELLTRIGGERS: { note: 'Cells that set off a trigger when something enters them.', line: `One cell and its trigger. ${place}` },
        TERRAIN: {
            note: 'The trees and rocks.',
            line: `One tree or rock. ${place}`,
            parts: game === 'td' ? [TYPE, TRIGGER] : [TYPE],
        },
        OVERLAY: { note: 'What lies on top of the ground: Tiberium, walls and fences.', line: `What’s on one cell. ${place}` },
        SMUDGE: { note: 'Craters and scorch marks.', line: 'One mark on the ground.', parts: [TYPE, CELL, ['Stage', 'How deep the crater is.']] },
        UNITS: { note: 'The vehicles there when the mission starts.', line: 'One vehicle.', parts: [HOUSE, TYPE, HEALTH, CELL, FACING, ORDER, TRIGGER] },
        SHIPS: { note: 'The ships there when the mission starts.', line: 'One ship.', parts: [HOUSE, TYPE, HEALTH, CELL, FACING, ORDER, TRIGGER] },
        INFANTRY: { note: 'The soldiers there when the mission starts.', line: 'One soldier.', parts: [HOUSE, TYPE, HEALTH, CELL, SPOT, ORDER, FACING, TRIGGER] },
        STRUCTURES: {
            note: 'The buildings there when the mission starts.',
            line: 'One building.',
            parts: [
                HOUSE,
                TYPE,
                HEALTH,
                CELL,
                FACING,
                TRIGGER,
                ...(game === 'ra'
                    ? ([
                          ['Can be sold', 'Whether the computer may sell it: 1 is yes.'],
                          ['Rebuilt', 'Whether the computer builds it again if it’s destroyed: 1 is yes.'],
                      ] as Part[])
                    : []),
            ],
        },
        BASE: { note: 'The base that the computer builds, in order.' },
        TEAMTYPES: { note: 'Groups of units that the computer sends out, and what each one does.', line: 'One kind of group: its rules, its units and its orders.' },
        TRIGGERS: {
            note: 'What makes things happen in the mission.',
            line: 'One trigger: when something happens, do something.',
            parts: [
                ['Event', 'What sets it off.'],
                ['Action', 'What it does.'],
                ['Number', 'What the event needs to know, such as how long to wait.'],
                ['Side', 'Which side it’s about.'],
                ['Team', 'The group of units it’s for, or None.'],
                ['Again', 'Whether it can go off more than once.'],
            ],
        },
        TRIGS: { note: 'What makes things happen in the mission: each says which events set it off, and what it then does.', line: 'One trigger.' },
        MAPPACK: { note: 'The land: which piece each cell shows. It’s packed, then written as text (Base64) over many lines.', line: 'Part of the packed map.' },
        OVERLAYPACK: { note: 'What lies on top of the land: ore, gems, walls and fences. It’s packed, then written as text (Base64) over many lines.', line: 'Part of the packed map.' },
        DIGEST: { note: 'A checksum of the rest of the file, so the game can tell whether two players have the same map.' },
    };
}

const DUNE2: Record<string, Guide> = (() => {
    const CELL: Part = ['Place', 'Where it is, counted along the rows of a map 64 cells wide.', cellOf(64)];
    return {
        BASIC: { note: 'The mission itself: the movies it shows, and what wins and loses it.' },
        MAP: { note: 'The land. The game makes it from one number, the seed, and then adds the spice.' },
        TEAMS: {
            note: 'Groups of units that the computer attacks with.',
            line: 'One group.',
            parts: [
                ['House', 'Whose it is.'],
                ['Behavior', 'What the group does, which picks its script.'],
                ['Moves by', 'What kind of units join it.'],
                ['Fewest', 'How many units it needs before it sets out.'],
                ['Most', 'How many units it can have.'],
            ],
        },
        UNITS: { note: 'The units there when the mission starts.', line: 'One unit.', parts: [['House', 'Whose it is.'], TYPE, HEALTH, CELL, FACING, ORDER] },
        STRUCTURES: {
            note: 'The buildings there when the mission starts.',
            line: 'One building. When its name starts with GEN, it’s a slab or a wall, and the number is the cell it’s on.',
            parts: [['House', 'Whose it is.'], TYPE, ['Health', 'How whole it is, where 256 is all of it. The game ignores this, and starts each building whole.', health], CELL],
        },
        REINFORCEMENTS: {
            note: 'Units that arrive later.',
            line: 'One unit to come.',
            parts: [
                ['House', 'Whose it is.'],
                TYPE,
                ['Arrives', 'Where it comes from: a side of the map, the air, or near a base.'],
                ['When', 'How long until it comes. A + was meant to make it come again and again, but the game misreads it, and it comes once.'],
            ],
        },
        CHOAM: { note: 'What the starport has for sale.', line: 'One kind of unit, and how many there are.' },
        ATREIDES: { note: 'How House Atreides plays this mission.' },
        ORDOS: { note: 'How House Ordos plays this mission.' },
        HARKONNEN: { note: 'How House Harkonnen plays this mission.' },
        FREMEN: { note: 'How the Fremen play this mission.' },
        SARDAUKAR: { note: 'How the Sardaukar play this mission.' },
        MERCENARY: { note: 'How the mercenaries play this mission.' },
    };
})();

const TS: Record<string, Guide> = (() => {
    const ACROSS: Part = ['X', 'Its cell along one side of the diamond-shaped map.'];
    const DOWN: Part = ['Y', 'Its cell along the other side.'];
    const TAG: Part = ['Tag', 'The tag that ties it to a trigger, or None.'];
    return {
        BASIC: { note: 'The map itself: its name, its movies and its rules.' },
        MAP: { note: 'How big the map is, which part is played on, and what the land looks like.' },
        PREVIEW: { note: 'How big the small picture of the map is.' },
        PREVIEWPACK: { note: 'The small picture of the map, for the menu. It’s packed, then written as text (Base64) over many lines.', line: 'Part of the packed picture.' },
        ISOMAPPACK5: { note: 'The land: which tile each cell shows, and how high it is. It’s packed, then written as text (Base64) over many lines.', line: 'Part of the packed map.' },
        OVERLAYPACK: { note: 'What lies on top of the land, such as ore, walls and bridges. It’s packed, then written as text (Base64) over many lines.', line: 'Part of the packed map.' },
        OVERLAYDATAPACK: {
            note: 'How each piece in the overlay looks: how rich the ore is, or which part of a wall. It’s packed, then written as text (Base64) over many lines.',
            line: 'Part of the packed map.',
        },
        WAYPOINTS: {
            note: 'Numbered places that the scripts use. On a multiplayer map, the first eight are where the players start.',
            line: 'One numbered place. The last three digits are its X, and the ones before them its Y.',
        },
        TERRAIN: { note: 'The trees, rocks and signs.', line: 'One tree or rock. The last three digits of the line’s name are its X, and the ones before them its Y.' },
        STRUCTURES: { note: 'The buildings there at the start.', line: 'One building.', parts: [HOUSE, TYPE, HEALTH, ACROSS, DOWN, FACING, TAG] },
        UNITS: { note: 'The vehicles there at the start.', line: 'One vehicle.', parts: [HOUSE, TYPE, HEALTH, ACROSS, DOWN, FACING, ORDER, TAG] },
        AIRCRAFT: { note: 'The aircraft there at the start.', line: 'One aircraft.', parts: [HOUSE, TYPE, HEALTH, ACROSS, DOWN, FACING, ORDER, TAG] },
        INFANTRY: { note: 'The soldiers there at the start.', line: 'One soldier.', parts: [HOUSE, TYPE, HEALTH, ACROSS, DOWN, SPOT, ORDER, FACING, TAG] },
        SMUDGE: { note: 'Craters and scorch marks.' },
        LIGHTING: { note: 'How bright the map is, and in what color.' },
        HOUSES: { note: 'The sides that take part.' },
        TRIGGERS: { note: 'What makes things happen.' },
        EVENTS: { note: 'What sets each trigger off.' },
        ACTIONS: { note: 'What each trigger does.' },
        TAGS: { note: 'What ties triggers to the things they watch.' },
        CELLTAGS: { note: 'Cells that set off a trigger when something enters them.' },
        TASKFORCES: { note: 'Which units make up each of the computer’s groups.' },
        SCRIPTTYPES: { note: 'What the computer’s groups do, step by step.' },
        TEAMTYPES: { note: 'The computer’s groups: a task force, and the script it follows.' },
        DIGEST: { note: 'A checksum of the rest of the file, so the game can tell whether two players have the same map.' },
    };
})();

const COMPASS: Record<string, string> = { N: 'north', NE: 'northeast', E: 'east', SE: 'southeast', S: 'south', SW: 'southwest', W: 'west', NW: 'northwest' };
/** What a soldier is doing in each animation. */
const MOVES: Record<string, string> = {
    ready: 'Standing around.',
    guard: 'Standing with the weapon drawn.',
    prone: 'Lying down.',
    walk: 'Walking.',
    fireup: 'Firing while standing.',
    fireprone: 'Firing while lying down.',
    down: 'Going from standing to lying down.',
    up: 'Getting up from lying down.',
    crawl: 'Moving while lying down.',
    idle1: 'Something to do while standing idle, now and then.',
    idle2: 'Another thing to do while standing idle.',
    die1: 'Dying from gunfire.',
    die2: 'Dying in an explosion.',
    die3: 'Dying in an explosion, another way.',
    die4: 'Dying from the shock of an explosion.',
    die5: 'Dying by fire.',
    fly: 'Flying, with a jump jet.',
    hover: 'Hovering, with a jump jet.',
    tumble: 'Tumbling out of the air, with a jump jet.',
    firefly: 'Firing while flying, with a jump jet.',
    deploy: 'Digging in, or setting up the weapon.',
    deployed: 'Dug in.',
    deployedfire: 'Firing while dug in.',
    deployedidle: 'Something to do while dug in.',
    undeploy: 'Getting back up after digging in.',
    paradrop: 'Coming down by parachute.',
    cheer: 'Cheering.',
    panic: 'Running in panic.',
};
/** An infantry's animations in art.ini: a section named by a soldier's Sequence=. */
const SEQUENCE: Guide = {
    note: 'Where each of a soldier’s animations is in their sprite. Soldiers whose Sequence names this section use it.',
    lineOf: (name, value) =>
        /^\s*\d+\s*,\s*\d+\s*,\s*\d+/.test(value)
            ? {
                  line: MOVES[name.toLowerCase()] ?? 'One of the soldier’s animations.',
                  parts: [
                      ['First frame', 'Where it starts in the sprite. The file counts frames from 0.', (v) => (/^\d+$/.test(v) ? `${v} (frame ${n(Number(v) + 1)} of the sprite)` : v)],
                      ['Frames', 'How many frames it has, seen from one direction.', (v) => (v === '0' ? '0 (there’s no such animation)' : v)],
                      [
                          'Step to the next direction',
                          'How many frames further on the same animation starts for the next of the 8 directions a soldier can face.',
                          (v) => (v === '0' ? '0 (it looks the same whichever way they face)' : v),
                      ],
                      ['Faces afterward', 'Which way the soldier faces once it’s over.', (v) => (COMPASS[v.toUpperCase()] ? `${v} (${COMPASS[v.toUpperCase()]})` : v)],
                  ],
              }
            : undefined,
};
/** The sections of an INI that are infantry's animations: the ones a Sequence= names, and in the games' own files all are called so. */
function sequencesIn(lines: { text: string }[]): Set<string> {
    const out = new Set<string>();
    for (const { text } of lines) {
        const name = /^\s*Sequence\s*=\s*([^;]+)/i.exec(text)?.[1] ?? /^\s*\[(\w*Sequence)\]/i.exec(text)?.[1];
        if (name) out.add(name.trim().toUpperCase());
    }
    return out;
}

const guides = (game: IniGame): Record<string, Guide> => (game === 'dune2' ? DUNE2 : game === 'ts' ? TS : game ? classic(game) : {});

/** Which of Westwood's games a mission is for, from its sections. */
export function iniGame(ini: Ini): IniGame {
    if (ini.section('IsoMapPack5')) return 'ts';
    if (ini.section('MapPack')) return 'ra';
    if (ini.get('Map', 'Theater')) return 'td';
    return ini.get('Basic', 'TacticalPos') !== undefined || (ini.get('Basic', 'LosePicture') !== undefined && ini.section('Map')) ? 'dune2' : null;
}

/** Lines shown in one section, at most. */
const MOST_LINES = 2_000;

/** One line's bytes: where it starts, its text, and how long its ending (CR LF, LF, or nothing at the file's end) is. */
interface Line {
    at: number;
    text: string;
    ending: number;
}

function linesOf(text: string): Line[] {
    const out: Line[] = [];
    for (let at = 0; at < text.length;) {
        const lf = text.indexOf('\n', at);
        const next = lf < 0 ? text.length : lf + 1;
        let end = lf < 0 ? text.length : lf;
        if (end > at && lf >= 0 && text[end - 1] === '\r') end--;
        out.push({ at, text: text.slice(at, end), ending: next - end });
        at = next;
    }
    return out;
}

const ending = (l: Line): Field[] =>
    l.ending
        ? [
              field(
                  'End of the line',
                  l.at + l.text.length,
                  l.ending,
                  l.ending === 2 ? 'CR LF' : 'LF',
                  l.ending === 2 ? 'A carriage return and a line feed, as DOS and Windows end lines.' : 'A line feed.'
              ),
          ]
        : [];
/** Where a line's comment starts, or its end. */
const commentAt = (text: string) => {
    const at = text.indexOf(';');
    return at < 0 ? text.length : at;
};

/** A setting's bytes: its name, the =, its value and its parts, and a comment after it. */
function settingParts(l: Line, guide: Pick<Guide, 'parts'> | undefined): Field[] {
    const eq = l.text.indexOf('=');
    const stop = commentAt(l.text);
    const value = l.text.slice(eq + 1, stop);
    const out: Field[] = [];
    out.push(field('Name', l.at, eq + 1, l.text.slice(0, eq).trim(), 'What the program looks it up by, with the = after it. Capital and small letters are the same.'));
    if (value) {
        const whole = field('Value', l.at + eq + 1, value.length, glimpse(value) || '(blank)', 'What it’s set to.');
        const pieces = value.split(',');
        const parts = guide?.parts;
        if (parts && pieces.length <= 64) {
            let at = whole.offset;
            whole.children = pieces.flatMap((piece, i) => {
                const [name, note, show] = parts[i] ?? [`Part ${i + 1}`, 'What it’s for isn’t explained here.'];
                // A comma belongs to the value before it.
                const length = piece.length + (i + 1 < pieces.length ? 1 : 0);
                const said = piece.trim();
                const f = field(name, at, length, said ? (show?.(said) ?? glimpse(said)) : '(blank)', note, undefined, said);
                at += length;
                return length ? [f] : [];
            });
        }
        out.push(whole);
    }
    if (stop < l.text.length) out.push(field('Comment', l.at + stop, l.text.length - stop, glimpse(l.text.slice(stop + 1)), 'A note for people. Programs skip it.'));
    return [...out, ...ending(l)];
}

/** Every line of the file, by section. */
export function iniFields(text: string, game: IniGame): Field[] {
    const known = guides(game);
    const lines = linesOf(text);
    const sequences = sequencesIn(lines);
    const fields: Field[] = [];
    let room = { fields: 60_000, files: 60_000 };
    /** The lines `from` up to `to`, runs of comments and of blank lines as one each. */
    const body = (from: number, to: number, guide: Guide | undefined, inSection: boolean): Field[] => {
        const list = new Listed('More lines', undefined, { fields: room.fields, files: Math.min(MOST_LINES, room.files) });
        for (let i = from; i < to;) {
            const l = lines[i];
            const content = l.text.slice(0, commentAt(l.text)).trim();
            const kind = (x: Line) => (x.text.slice(0, commentAt(x.text)).trim() ? 'text' : x.text.includes(';') ? 'comment' : 'blank');
            const what = kind(l);
            if (what === 'text') {
                const length = l.text.length + l.ending;
                const eq = content.indexOf('=');
                if (eq > 0 && inSection) {
                    const value = content.slice(eq + 1).trim();
                    const name = content.slice(0, eq).trim();
                    const mine = guide?.lineOf?.(name, value) ?? guide;
                    list.add(field(name, l.at, length, glimpse(value), mine?.line ?? 'A setting: its name, and what it’s set to.'), () => settingParts(l, mine));
                } else
                    list.add(
                        field(
                            'Not read',
                            l.at,
                            length,
                            glimpse(content),
                            inSection ? 'It isn’t a setting (a name, = and a value), so programs skip it.' : 'It’s before the first section, so programs never find it.'
                        ),
                        () => []
                    );
                i++;
                continue;
            }
            let next = i + 1;
            while (next < to && kind(lines[next]) === what) next++;
            const last = lines[next - 1];
            const count = next - i;
            list.add(
                what === 'comment'
                    ? field(
                          count === 1 ? 'Comment' : 'Comments',
                          l.at,
                          last.at + last.text.length + last.ending - l.at,
                          glimpse(
                              lines
                                  .slice(i, Math.min(next, i + 8))
                                  .map((x) => x.text.replace(/^\s*;+/, '').trim())
                                  .join(' ')
                          ) || '(blank)',
                          'A note for people. Programs skip anything after a semicolon.'
                      )
                    : field(
                          count === 1 ? 'Blank line' : 'Blank lines',
                          l.at,
                          last.at + last.text.length + last.ending - l.at,
                          count === 1 ? undefined : `${count}`,
                          'Nothing, to keep things apart for people.'
                      ),
                () => []
            );
            i = next;
        }
        // Lists share what's left, as they do in Listed itself.
        room = { fields: list.spare.fields, files: Math.max(0, room.files - list.fields.length) };
        return list.fields;
    };
    const headerOf = (l: Line) =>
        l.text
            .slice(0, commentAt(l.text))
            .trim()
            .match(/^\[(.+)\]$/)?.[1];
    const starts = lines.flatMap((l, i) => (headerOf(l) === undefined ? [] : [i]));
    const first = starts[0] ?? lines.length;
    if (first > 0) fields.push(...body(0, first, undefined, false));
    starts.forEach((start, s) => {
        const l = lines[start];
        const name = headerOf(l)!;
        const to = starts[s + 1] ?? lines.length;
        const end = to < lines.length ? lines[to].at : text.length;
        const guide = known[name.toUpperCase()] ?? (sequences.has(name.toUpperCase()) ? SEQUENCE : undefined);
        const settings = lines.slice(start + 1, to).filter((x) => x.text.slice(0, commentAt(x.text)).trim().indexOf('=') > 0).length;
        const stop = commentAt(l.text);
        const whole = field(`[${name}]`, l.at, end - l.at, plural(settings, 'entry'), guide?.note ?? 'A section: the settings under its name.');
        if (room.files > 0) {
            const header = field('Heading', l.at, l.text.length + l.ending, `[${name}]`, 'The section’s name, in square brackets. Programs look for it by this.');
            if (stop < l.text.length)
                header.children = [
                    field('Name', l.at, stop, `[${name}]`, 'The section’s name.'),
                    field('Comment', l.at + stop, l.text.length - stop, glimpse(l.text.slice(stop + 1)), 'A note for people. Programs skip it.'),
                    ...ending(l),
                ];
            whole.children = [header, ...body(start + 1, to, guide, true)];
        } else whole.note += ` Its ${bytesLabel(whole.length)} aren’t shown line by line: the file has too many.`;
        fields.push(whole);
    });
    return fields;
}
