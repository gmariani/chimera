/**
 * What a cue sheet says: its lines, the files it names, and the tracks in them. Shared by the cue sheet reader and the
 * raw CD image one, which learns from it where the audio tracks start.
 */

/** Sectors (frames) in a second. */
export const SECOND = 75;
/** A CD's most tracks. */
const MOST_TRACKS = 99;
/** Far more lines than a disc's 99 tracks, with 99 indexes each, could need. */
const MOST_LINES = 20_000;

/** A word of a line: its text without quotes, and where it is, quotes and the spaces after it included. */
export interface Word {
    text: string;
    at: number;
    length: number;
}

export interface Line {
    at: number;
    length: number;
    number: number;
    /** In capitals; empty for a blank line. */
    command: string;
    words: Word[];
    /** All after the command, as it's written. */
    rest: string;
}

export interface CueFile {
    name: string;
    type: string;
    line: Line;
}

export interface CueIndex {
    number: number;
    /** In sectors, from the start of its file. */
    at: number;
    /** Which of the sheet's files it's in: a gap can be at the end of the file before. */
    file: number;
    line: Line;
}

export interface CueTrack {
    number: number;
    type: string;
    file: number;
    title?: string;
    performer?: string;
    indexes: CueIndex[];
    line: Line;
}

export interface CueSheet {
    lines: Line[];
    files: CueFile[];
    tracks: CueTrack[];
    title?: string;
    performer?: string;
    problems: string[];
}

/** Each kind of track: what it is in words, and how many bytes its sectors take in the file. */
export const TRACK_TYPES: Record<string, [about: string, size: number]> = {
    AUDIO: ['Audio', 2352],
    CDG: ['Karaoke (CD+G)', 2448],
    'MODE1/2048': ['Data (mode 1)', 2048],
    'MODE1/2352': ['Data (mode 1, whole sectors)', 2352],
    'MODE2/2048': ['Data (mode 2, form 1)', 2048],
    'MODE2/2324': ['Data (mode 2, form 2)', 2324],
    'MODE2/2336': ['Data (mode 2)', 2336],
    'MODE2/2352': ['Data (mode 2, whole sectors)', 2352],
    'CDI/2336': ['CD-i data', 2336],
    'CDI/2352': ['CD-i data (whole sectors)', 2352],
};

const COMMANDS = new Set(['CATALOG', 'CDTEXTFILE', 'FILE', 'FLAGS', 'INDEX', 'ISRC', 'PERFORMER', 'POSTGAP', 'PREGAP', 'REM', 'SONGWRITER', 'TITLE', 'TRACK']);

const latin1 = new TextDecoder('latin1');
const FILE_LINE = /^[ \t]*FILE[ \t]+\S.*$/im;
const TRACK_LINE = /^[ \t]*TRACK[ \t]+\d+[ \t]+[A-Z0-9/_]+[ \t]*\r?$/im;

/** A text file with a FILE line and a TRACK line: no other command is always there. */
export function sniffCue(data: Uint8Array): boolean {
    if (data.length < 20 || data.subarray(0, 1024).includes(0)) return false;
    const head = latin1.decode(data.subarray(0, 16_384));
    const file = FILE_LINE.exec(head);
    return !!file && TRACK_LINE.test(head.slice(file.index));
}

/** Text as UTF-8 when it is, or Windows' Western character set, as older programs wrote it. */
function decoder(data: Uint8Array): (bytes: Uint8Array) => string {
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(data);
        return (bytes) => new TextDecoder().decode(bytes);
    } catch {
        return (bytes) => new TextDecoder('windows-1252').decode(bytes);
    }
}

const isSpace = (c: number) => c === 32 || c === 9 || c === 13;

function linesOf(data: Uint8Array): Line[] {
    const decode = decoder(data);
    const lines: Line[] = [];
    let at = data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf ? 3 : 0;
    while (at < data.length && lines.length < MOST_LINES) {
        const newline = data.indexOf(10, at);
        const end = newline < 0 ? data.length : newline;
        const words: Word[] = [];
        let p = at;
        while (p < end && isSpace(data[p])) p++;
        while (p < end && words.length < 100) {
            const start = p;
            const quote = data[p] === 0x22 ? data.indexOf(0x22, p + 1) : -1;
            const quoted = quote >= 0 && quote < end;
            if (quoted) p = quote + 1;
            else while (p < end && !isSpace(data[p])) p++;
            const text = decode(quoted ? data.subarray(start + 1, p - 1) : data.subarray(start, p));
            while (p < end && isSpace(data[p])) p++;
            words.push({ text, at: start, length: p - start });
        }
        const next = newline < 0 ? end : end + 1;
        const rest = words.length > 1 ? decode(data.subarray(words[1].at, end)).trim() : '';
        lines.push({ at, length: next - at, number: lines.length + 1, command: words[0]?.text.toUpperCase() ?? '', words, rest });
        at = next;
    }
    return lines;
}

/** A time as minutes:seconds:frames, in sectors; NaN when it isn't one. */
export function timeAt(text: string | undefined): number {
    const m = /^(\d{1,4}):(\d{1,2}):(\d{1,2})$/.exec(text ?? '');
    if (!m || Number(m[2]) > 59 || Number(m[3]) >= SECOND) return NaN;
    return (Number(m[1]) * 60 + Number(m[2])) * SECOND + Number(m[3]);
}

export function readCue(data: Uint8Array): CueSheet {
    const lines = linesOf(data);
    const sheet: CueSheet = { lines, files: [], tracks: [], problems: [] };
    const { files, tracks, problems } = sheet;
    let track: CueTrack | undefined;
    // Past the most a CD has, tracks aren't kept, nor what's said of them.
    let extra = 0;
    for (const line of lines) {
        const { command, words, rest, number } = line;
        const where = `Line ${number.toLocaleString('en-US')}`;
        // Whole-line text may be in quotes, or not.
        const text = words.length === 2 ? words[1].text : rest;
        if (command === 'FILE') {
            // An unquoted name can have spaces: the type is the last word.
            const type = words.length > 2 ? words.at(-1)!.text.toUpperCase() : '';
            const name = words.length > 3 ? rest.slice(0, rest.length - words.at(-1)!.text.length).trim() : (words[1]?.text ?? '');
            files.push({ name, type, line });
            if (!name) problems.push(`${where} doesn’t name a file.`);
            else if (!['BINARY', 'MOTOROLA', 'AIFF', 'WAVE', 'MP3'].includes(type)) problems.push(`${where} says “${name}” is of type “${type}”, which isn’t one a cue sheet can have.`);
        } else if (command === 'TRACK') {
            const n = /^\d{1,3}$/.test(words[1]?.text ?? '') ? Number(words[1].text) : NaN;
            const type = words[2]?.text.toUpperCase() ?? '';
            if (!files.length) problems.push(`${where} starts a track before any file is named.`);
            if (tracks.length === MOST_TRACKS) {
                extra++;
                track = undefined;
                continue;
            }
            const last = tracks.at(-1);
            if (!(n >= 1 && n <= MOST_TRACKS)) problems.push(`${where} gives a track the number “${words[1]?.text ?? ''}”: a CD’s go from 1 to 99.`);
            else if (last && n !== last.number + 1) problems.push(`${where} has track ${n} after track ${last.number}: they should follow one another.`);
            if (!TRACK_TYPES[type]) problems.push(`${where} has a track of type “${type}”, which isn’t a known one: it isn’t taken out.`);
            track = { number: Number.isNaN(n) ? tracks.length + 1 : n, type, file: files.length - 1, indexes: [], line };
            tracks.push(track);
        } else if (command === 'INDEX') {
            const n = /^\d{1,2}$/.test(words[1]?.text ?? '') ? Number(words[1].text) : NaN;
            const at = timeAt(words[2]?.text);
            if (!track) {
                if (!extra) problems.push(`${where} has an index that isn’t in a track.`);
            } else if (Number.isNaN(n) || Number.isNaN(at))
                problems.push(`${where} isn’t an index a player can use: it takes a number from 0 to 99, then minutes:seconds:frames, with seconds to 59 and frames to 74.`);
            else {
                const before = track.indexes.at(-1);
                if (before && (n <= before.number || (at < before.at && before.file === files.length - 1)))
                    problems.push(`${where} has index ${n} at or before the one ahead of it: they should go up.`);
                track.indexes.push({ number: n, at, file: files.length - 1, line });
            }
        } else if (command === 'PREGAP' || command === 'POSTGAP') {
            if (Number.isNaN(timeAt(words[1]?.text))) problems.push(`${where} gives a gap’s length as “${rest}”, which isn’t minutes:seconds:frames.`);
        } else if (command === 'TITLE' || command === 'PERFORMER') {
            const target = track ?? sheet;
            if (command === 'TITLE') target.title ??= text;
            else target.performer ??= text;
        } else if (command === 'CATALOG') {
            if (!/^\d{13}$/.test(text)) problems.push(`${where} gives the disc’s catalog number as “${text}”: it should be 13 digits.`);
        } else if (command && !COMMANDS.has(command)) problems.push(`${where} isn’t a cue sheet command: “${`${words[0].text} ${rest}`.trim().slice(0, 60)}”.`);
    }
    for (const t of tracks) if (!t.indexes.some((i) => i.number === 1)) problems.push(`Track ${t.number} has no index 1, which says where it starts: it isn’t taken out.`);
    if (extra) problems.push(`It has ${(MOST_TRACKS + extra).toLocaleString('en-US')} tracks, more than the 99 a CD can: the rest aren’t read.`);
    const last = lines.at(-1);
    if (last && last.at + last.length < data.length) problems.push(`It has more than ${MOST_LINES.toLocaleString('en-US')} lines: the rest aren’t read.`);
    return sheet;
}

/** A track's place in one of the sheet's files, in bytes. */
export interface Span {
    track: CueTrack;
    /** Where the gap before it starts (index 0), when that's in this file; `at` when there's none. */
    gapAt: number;
    /** Where the track itself starts (index 1). */
    at: number;
    end: number;
}

/**
 * Where each of a file's tracks is in it, from the start of its sectors: times count sectors, whose size is the track's
 * own. A gap at the end of a file, before a track in the next, stays with the track before it, as it plays.
 */
export function spansOf(sheet: CueSheet, file: number, length: number): Span[] {
    const spans: Span[] = [];
    let [sector, byte, size] = [0, 0, 0];
    const place = (at: number, own: number) => {
        // Sectors up to here are of the size of the track before.
        byte += (at - sector) * (size || own);
        sector = at;
        return byte;
    };
    for (const track of sheet.tracks) {
        const own = TRACK_TYPES[track.type]?.[1];
        const start = track.indexes.find((i) => i.number === 1);
        if (!own || start?.file !== file) continue;
        const gap = track.indexes.find((i) => i.number === 0 && i.file === file);
        const gapAt = place(gap?.at ?? start.at, own);
        size = own;
        const at = place(start.at, own);
        const last = spans.at(-1);
        if (last) last.end = Math.min(last.end, gapAt);
        spans.push({ track, gapAt, at, end: length });
    }
    return spans;
}

const two = (v: number) => String(v).padStart(2, '0');
/** A count of sectors as minutes:seconds:frames. */
export const timeOf = (sectors: number) => `${two(Math.floor(sectors / SECOND / 60))}:${two(Math.floor(sectors / SECOND) % 60)}:${two(sectors % SECOND)}`;

/** What a track taken out is called: its number and title, without what a file's name can't have. */
export function trackName(track: CueTrack, extension: string): string {
    const title = track.title
        ?.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
    return `${title ? `${two(track.number)} ${title}` : `Track ${two(track.number)}`}.${extension}`;
}

/** The file a sheet names, without the folders before it: companions are found by name alone. */
export const baseName = (name: string) => name.split(/[\\/]/).at(-1) ?? name;
