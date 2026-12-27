import { bytesLabel, field } from '../../core/bytes';
import { n, plural } from '../../core/field-reader';
import type { Entry, Field, FormatParser, Link, TableRow } from '../../core/types';
import { dataOf, isSilent, soundOf } from '../cd-raw/data';
import { SECTOR, syncAt } from '../cd-raw/sniff';
import { detect } from '../index';
import { baseName, type CueFile, type CueSheet, type Line, readCue, sniffCue, spansOf, timeAt, timeOf, TRACK_TYPES, trackName } from './sheet';

/**
 * A cue sheet (.cue), first CDRWIN's: a text file that says what tracks a CD has, and where each is in the files that
 * hold them, a raw CD image (.bin) or sounds. One command to a line: FILE names a file, TRACK starts a track in it, and
 * INDEX says where it starts, as minutes:seconds:frames from the file's start, 75 frames to a second. Index 0 is the
 * gap before a track, and index 1 the track. PREGAP and POSTGAP are silence that's on the disc but in no file. TITLE and
 * PERFORMER are for CD-Text, the names a player shows.
 *
 * As GNU ccd2cue's manual (https://www.gnu.org/software/ccd2cue/manual/, appendix C) and libodraw's "CUE sheet format"
 * (https://github.com/libyal/libodraw, Joachim Metz) describe it; the fields' terms are the commands. Real sheets put
 * the commands before the first FILE in any order, so that isn't checked.
 */

const FILE_TYPES: Record<string, string> = {
    BINARY: 'Sectors, as a raw CD image or an .iso has them',
    MOTOROLA: 'Sectors, with each sample’s high byte first',
    AIFF: 'Sound (AIFF)',
    WAVE: 'Sound (WAV)',
    MP3: 'Sound (MP3)',
};
const FLAGS: Record<string, string> = { DCP: 'may be copied', '4CH': 'four channels', PRE: 'high notes made louder, for the player to turn down', SCMS: 'copies may not be copied again' };

/** What each command is called in words, and what it's for. */
const COMMANDS: Record<string, [string, string]> = {
    CATALOG: ['Catalog number', 'The number on the disc’s barcode, 13 digits.'],
    CDTEXTFILE: ['CD-Text file', 'A file with the names a player shows.'],
    FILE: ['File', 'The file the tracks after this are in.'],
    TRACK: ['Track', 'Starts a track: its number on the disc, and what kind it is.'],
    TITLE: ['Title', 'A player shows it, from the disc’s CD-Text: the disc’s before the first track, or a track’s own.'],
    PERFORMER: ['Performer', 'Who plays it, on the whole disc or on this track.'],
    SONGWRITER: ['Songwriter', 'Who wrote it.'],
    ISRC: ['Recording code', 'The recording’s own number (ISRC), which stays the same on any disc it’s on.'],
    FLAGS: ['Flags', 'What the disc tells a player about the track.'],
    PREGAP: ['Silence before', 'Silence to put on the disc before the track, which isn’t in the file.'],
    POSTGAP: ['Silence after', 'Silence to put on the disc after the track, which isn’t in the file.'],
    REM: ['Remark', 'A note. Programs that make cue sheets keep the year, genre and disc’s ID here.'],
};

/** The parts of a line, each up to where the next starts. */
function wordFields(line: Line, parts: [name: string, value: string, note: string][]): Field[] {
    const [first, ...words] = line.words;
    const end = line.at + line.length;
    const start = words[0]?.at ?? end;
    const fields = [field('Command', line.at, start - line.at, first.text, 'What the line says.')];
    parts.forEach(([name, value, note], i) => {
        if (!words[i]) return;
        const next = i + 1 < parts.length ? (words[i + 1]?.at ?? end) : end;
        fields.push(field(name, words[i].at, next - words[i].at, value, note, undefined, words[i].text));
    });
    return fields;
}

function lineField(line: Line): Field {
    const { command, words, rest } = line;
    const put = (name: string, value: string, note: string, children?: Field[]): Field => ({ ...field(name, line.at, line.length, value, note, command, rest), ...(children ? { children } : {}) });
    if (!command) return field('Blank line', line.at, line.length, '', 'Skipped.');
    if (command === 'INDEX') {
        const at = timeAt(words[2]?.text);
        const time = Number.isNaN(at) ? 'Not a time' : `${words[2].text} (sector ${n(at)})`;
        const gap = Number(words[1]?.text) === 0;
        const first = Number(words[1]?.text) === 1;
        return put(
            gap ? 'Gap starts' : first ? 'Track starts' : 'Point in the track',
            time,
            'A place in the file, as minutes:seconds:frames from its start. There are 75 frames, or sectors, per second.',
            [
                ...wordFields(line, [
                    [
                        'Number',
                        gap ? '0: the gap before the track' : first ? '1: the track’s start' : (words[1]?.text ?? ''),
                        '0 is the gap before the track, 1 the track, and 2 to 99 points inside it.',
                    ],
                    ['Time', time, 'Minutes, seconds and frames.'],
                ]),
            ]
        );
    }
    const [name, note] = COMMANDS[command] ?? ['Not known', 'Not a cue sheet command.'];
    const text = words.length === 2 ? words[1].text : rest;
    if (command === 'FLAGS')
        return put(
            name,
            words
                .slice(1)
                .map((w) => FLAGS[w.text.toUpperCase()] ?? w.text)
                .join(', '),
            note
        );
    return put(name, text, note);
}

/** The sheet as fields: the disc's own lines, then each file with its tracks, each with its lines. */
function sheetFields(data: Uint8Array, sheet: CueSheet): Field[] {
    const fields: Field[] = [];
    const first = sheet.lines[0]?.at ?? 0;
    if (first) fields.push(field('Byte order mark', 0, first, 'UTF-8', 'Says that the text is in UTF-8.'));
    let file: Field | undefined;
    let track: Field | undefined;
    const files = new Map(sheet.files.map((f) => [f.line, f]));
    const tracks = new Map(sheet.tracks.map((t) => [t.line, t]));
    const grow = (f: Field | undefined, line: Line) => {
        if (f) f.length = line.at + line.length - f.offset;
    };
    for (const line of sheet.lines) {
        const f = files.get(line);
        const t = tracks.get(line);
        if (f) {
            track = undefined;
            const type = FILE_TYPES[f.type] ?? `Not a known type (${f.type})`;
            const words =
                line.words.length === 3
                    ? wordFields(line, [
                          ['Name', f.name, 'In quotes when it has spaces.'],
                          ['Type', type, 'How the file holds its tracks.'],
                      ])
                    : undefined;
            file = field(`File “${f.name}”`, line.at, line.length, type, COMMANDS.FILE[1], 'FILE');
            file.children = [{ ...field('Name and type', line.at, line.length, f.name, COMMANDS.FILE[1], 'FILE', line.rest), ...(words ? { children: words } : {}) }];
            fields.push(file);
        } else if (t) {
            const kind = TRACK_TYPES[t.type]?.[0] ?? `Not a known type (${t.type})`;
            track = field(`Track ${t.number}`, line.at, line.length, `${kind}${t.title ? `, “${t.title}”` : ''}`, COMMANDS.TRACK[1], 'TRACK');
            track.children = [
                {
                    ...field('Number and kind', line.at, line.length, `${t.number}, ${kind}`, COMMANDS.TRACK[1], 'TRACK', line.rest),
                    children: wordFields(line, [
                        ['Number', String(t.number), 'From 1 to 99, one after another.'],
                        ['Kind', kind, 'What the track holds and, after the slash, how many bytes each of its sectors takes in the file.'],
                    ]),
                },
            ];
            (file?.children ?? fields).push(track);
            grow(file, line);
        } else {
            (track?.children ?? file?.children ?? fields).push(lineField(line));
            grow(track, line);
            grow(file, line);
        }
    }
    const last = sheet.lines.at(-1);
    const end = last ? last.at + last.length : first;
    if (end < data.length) fields.push(field('Not read', end, data.length - end, bytesLabel(data.length - end), 'More lines than a disc could need.'));
    return fields;
}

/** Where a WAV's samples are, when they're as a CD has them (16-bit stereo at 44,100 Hz). */
function cdSamples(data: Uint8Array): [from: number, to: number] | null {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (data.length < 44 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) return null;
    let fits = false;
    for (let at = 12; at + 8 <= data.length;) {
        const [id, size] = [view.getUint32(at), view.getUint32(at + 4, true)];
        if (id === 0x666d7420 && at + 24 <= data.length)
            fits = view.getUint16(at + 8, true) === 1 && view.getUint16(at + 10, true) === 2 && view.getUint32(at + 12, true) === 44_100 && view.getUint16(at + 22, true) === 16;
        if (id === 0x64617461) return fits ? [at + 8, Math.min(data.length, at + 8 + size)] : null;
        at += 8 + size + (size & 1);
    }
    return null;
}

const COLUMNS = [
    { key: 'track', label: 'Track', numeric: true },
    { key: 'title', label: 'Title' },
    { key: 'performer', label: 'Performer' },
    { key: 'kind', label: 'Kind' },
    { key: 'starts', label: 'Starts' },
    { key: 'length', label: 'Length' },
];

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffCue(data)) throw new Error('This isn’t a cue sheet: it has no FILE line followed by a TRACK line.');
        const sheet = readCue(data);
        const warnings = sheet.problems.length > 50 ? [...sheet.problems.slice(0, 50), `${n(sheet.problems.length - 50)} more lines have something wrong with them.`] : [...sheet.problems];
        const alerts: string[] = [];
        const links: Link[] = [];
        const missing: string[] = [];
        const entries: Entry[] = [];
        const rows = new Map(sheet.tracks.map((t) => [t, { starts: '', length: '' }]));

        const about = (f: CueFile) => baseName(f.name);
        const found = sheet.files.map((f) => {
            if (!f.name) return undefined;
            if (/^\\\\|^\/\/|^[a-z][a-z0-9+.-]+:\/\//i.test(f.name)) alerts.push(`It names a file on another computer (“${f.name}”): a program that opens this cue sheet would connect to it.`);
            else if (/(^|[\\/])\.\.([\\/]|$)/.test(f.name)) warnings.push(`It names a file outside its own folder: “${f.name}”.`);
            const c = context.find?.(about(f)).find((x) => x.data !== data);
            if (context.find && !links.some((l) => l.name === about(f))) {
                links.push({ name: about(f), role: 'Holds the tracks', source: c?.source });
                if (!c) missing.push(about(f));
            }
            return c?.data;
        });
        // Tracks don't overlap, so together they're no bigger than the files: a sheet that has one again and again isn't followed.
        let room = [...new Set(found)].reduce((sum, d) => sum + (d?.length ?? 0), 0);
        const taken = new Set<number>();
        let repeated = 0;

        sheet.files.forEach((file, index) => {
            const bytes = found[index];
            const sound = !['BINARY', 'MOTOROLA'].includes(file.type);
            const place = bytes && file.type === 'WAVE' ? cdSamples(bytes) : null;
            const [from, to] = sound ? (place ?? [0, 0]) : [0, bytes?.length ?? 0];
            const known = !!bytes && (!sound || !!place);
            const spans = spansOf(sheet, index, known ? to - from : Infinity);
            const put = (name: string, at: number, out: Uint8Array, meta: Record<string, string>) =>
                entries.push({ name, label: name, offset: 0, size: out.length, data: out, meta: { ...meta, From: `${about(file)}, at ${n(at)}` } });
            for (const { track, gapAt, at, end } of spans) {
                const [kind, size] = TRACK_TYPES[track.type];
                const row = rows.get(track)!;
                row.starts = timeOf(track.indexes.find((i) => i.number === 1)!.at);
                if (Number.isFinite(end) && end > at) row.length = timeOf(Math.floor((end - at) / size));
                if (!bytes) continue;
                const audio = track.type === 'AUDIO';
                if (!known) {
                    // Any other sound file is only given whole, when it's all one track.
                    if (spans.length === 1 && room >= bytes.length) {
                        room -= bytes.length;
                        put(about(file), 0, bytes, { Track: String(track.number), Kind: kind });
                    } else if (!taken.has(index)) {
                        taken.add(index);
                        warnings.push(`“${about(file)}” isn’t a WAV of CD sound (16-bit stereo at 44,100 Hz), so its tracks can’t be taken out one by one.`);
                    }
                    continue;
                }
                if (at >= to - from || at < 0) {
                    warnings.push(`Track ${track.number} starts at ${row.starts}, past the end of “${about(file)}”: the cue sheet is for another file, or the file was cut short.`);
                    continue;
                }
                if (end <= at) {
                    warnings.push(`Track ${track.number} has no length: the next one starts at or before it.`);
                    continue;
                }
                const need = end - Math.max(0, gapAt);
                if (need > room) {
                    repeated++;
                    continue;
                }
                room -= need;
                const part = bytes.subarray(from + at, from + end);
                if (sound && !audio) {
                    warnings.push(`Track ${track.number} is said to hold data, but “${about(file)}” is a sound.`);
                    continue;
                }
                const isData = !sound && syncAt(part, 0);
                if (audio && isData) warnings.push(`Track ${track.number} is said to be audio, but it starts as a data sector does: played, it would be noise.`);
                if (!audio && size === SECTOR && !isData) warnings.push(`Track ${track.number} is said to hold data in whole sectors, but it doesn’t start with a sector’s start mark.`);
                if (audio && !isData) {
                    const swapped = file.type === 'MOTOROLA';
                    put(trackName(track, 'wav'), at, soundOf(part, swapped), { Track: String(track.number), Kind: isSilent(part) ? 'Audio, silent' : 'Audio' });
                    // Sound in the gap before a track is only heard by playing back into it: some discs hide a song before the first.
                    const gap = bytes.subarray(from + Math.max(0, gapAt), from + at);
                    if (gap.length && !isSilent(gap))
                        put(trackName(track, 'wav').replace(/\.wav$/, ' (gap before it).wav'), gapAt, soundOf(gap, swapped), { Track: String(track.number), Kind: 'Audio, in the gap' });
                } else {
                    const out = dataOf(part, isData ? SECTOR : size);
                    put(trackName(track, detect(out, null).id === 'iso' ? 'iso' : 'bin'), at, out, { Track: String(track.number), Kind: kind });
                }
            }
        });
        if (repeated) warnings.push(`${plural(repeated, 'track')} ${repeated === 1 ? 'takes' : 'take'} in bytes that others do: ${repeated === 1 ? 'it isn’t' : 'they aren’t'} taken out.`);

        const audio = sheet.tracks.filter((t) => t.type === 'AUDIO').length;
        const others = sheet.tracks.length - audio;
        return {
            title: 'Cue sheet',
            summary: [
                ...(sheet.title ? [['Title', sheet.title] as [string, string]] : []),
                ...(sheet.performer ? [['Performer', sheet.performer] as [string, string]] : []),
                ['Tracks', [audio ? `${n(audio)} of audio` : '', others ? `${n(others)} of data` : ''].filter(Boolean).join(', ') || 'None'],
                ['Files', sheet.files.length > 3 ? plural(sheet.files.length, 'file') : sheet.files.map(about).join(', ')],
            ],
            fields: sheetFields(data, sheet),
            ...(entries.length ? { entries } : {}),
            preview: {
                kind: 'table',
                columns: COLUMNS,
                groups: [...new Set(sheet.files.map(about))],
                rows: sheet.tracks.map((t): TableRow => {
                    const file = sheet.files[t.file];
                    return {
                        group: file ? about(file) : '',
                        cells: { track: String(t.number), title: t.title ?? '', performer: t.performer ?? sheet.performer ?? '', kind: TRACK_TYPES[t.type]?.[0] ?? t.type, ...rows.get(t)! },
                        places: { track: { offset: t.line.at, length: t.line.length } },
                    };
                }),
            },
            links,
            wanted: missing.length ? `Open ${missing.length > 3 ? `the ${n(missing.length)} files it names` : missing.join(' and ')} as well, to take the tracks out.` : undefined,
            warnings,
            ...(alerts.length ? { alerts } : {}),
        };
    },
};

export default parser;
