import { bytesLabel, field } from '../../core/bytes';
import { type BitPart, FieldReader, h, n, plural } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { Entry, Field, FormatParser, Link, ParseContext } from '../../core/types';
import { detect } from '../index';
import { baseName, readCue, sniffCue, type Span, spansOf, trackName } from '../cue/sheet';
import { edc, eccMatches } from './codes';
import { DATA, FORMLESS_DATA, isSilent, isXa, soundOf, twice } from './data';
import { SECTOR, sectorSpacing, sniffCdRaw, syncAt } from './sniff';

/**
 * A raw CD image (.bin, .img): every sector as the disc holds it, 2,352 bytes, where an .iso keeps only the 2,048 of
 * data in each. PlayStation, Saturn and Video CD images are mostly these, with a .cue file beside them that says where
 * each track starts. Data sectors start with a sync pattern, their address (minutes, seconds and 75ths, each in BCD,
 * counted from 2 seconds before the first) and a mode:
 *
 *   mode 0  empty
 *   mode 1  2,048 bytes of data, EDC (a CRC), 8 zeros, ECC (which can fix errors)
 *   mode 2  2,336 bytes of data; on CD-ROM XA discs, a subheader twice, then form 1 (2,048 bytes, EDC, ECC) or form 2
 *           (2,324 bytes for sound and video, and an EDC that may be left at 0)
 *
 * Audio sectors are only samples: 588 of 16-bit stereo at 44,100 Hz. Nothing marks them, so without the .cue the audio
 * tracks after the data can't be told apart, and come out as one. With it open too (see ../cue), each is on its own.
 *
 * Sectors are as ECMA-130 (https://ecma-international.org/publications-and-standards/standards/ecma-130/) has them, whose
 * names the fields go by. CD-ROM XA's subheader and forms are from psx-spx
 * (https://psx-spx.consoledev.net/cdromformat/; facts only), and go by its names.
 */

const FORM2_DATA = 2324;
/** Sectors in a second. */
const SECOND = 75;
/** The first sector's address: 2 seconds, after the pause every disc starts with. */
const FIRST = 2 * SECOND;
/** The shortest a track may be: 4 seconds (IEC 908). Anything shorter inside a data track is damage. */
const SHORTEST_TRACK = 4 * SECOND;

const AUDIO = -1;
/** The mode of each sector: 0 to 2, any other its header has, or AUDIO where there's no sync pattern. */
type Modes = Int16Array;

interface Run {
    audio: boolean;
    /** The first sector, and the one after the last. */
    from: number;
    to: number;
    mode: number;
    /** What the cue sheet says it is: a track, or the gap before one. */
    track?: Span['track'];
    gap?: boolean;
}

/** Consecutive sectors of one kind: the disc's tracks, as well as they can be told without its .cue. */
function runsOf(modes: Modes): Run[] {
    const runs: Run[] = [];
    for (let from = 0; from < modes.length;) {
        const mode = modes[from];
        let to = from + 1;
        while (to < modes.length && modes[to] === mode) to++;
        const last = runs.at(-1);
        // Too short for a track, with data on both sides: sectors whose header is damaged, or empty ones between files.
        const inside = last && !last.audio && ((to - from < SHORTEST_TRACK && to < modes.length && modes[to] !== AUDIO) || (mode !== AUDIO && (mode === last.mode || mode === 0 || mode > 2)));
        if (inside) last.to = to;
        // Empty sectors before a track are its pause.
        else if (last && !last.audio && last.mode === 0 && mode !== AUDIO) Object.assign(last, { to, mode });
        else runs.push({ audio: mode === AUDIO, from, to, mode });
        from = to;
    }
    return runs;
}

/** The runs cut where the cue sheet's tracks and the gaps before them start. */
function cutAt(runs: Run[], spans: Span[]): Run[] {
    const marks = spans.flatMap((s) => [
        { at: s.gapAt / SECTOR, track: s.track, gap: s.gapAt < s.at },
        { at: s.at / SECTOR, track: s.track, gap: false },
    ]);
    const pieces: Run[] = [];
    let next = 0;
    let now: (typeof marks)[number] | undefined;
    for (const run of runs)
        for (let from = run.from; from < run.to;) {
            while (next < marks.length && marks[next].at <= from) now = marks[next++];
            const to = Math.min(run.to, marks[next]?.at ?? Infinity);
            pieces.push({ ...run, from, to, track: now?.track, gap: now?.gap });
            from = to;
        }
    return pieces;
}

/** Where the tracks are by the cue sheet of the same name, when it's open too and is for this file. */
function fromCue(context: ParseContext, base: string, count: number, links: Link[], warnings: string[]): Span[] | null {
    if (!context.find || !context.name) return null;
    const file = context.find(`${base}.cue`).find((c) => sniffCue(c.data));
    links.push({ name: `${base}.cue`, role: 'Says where each track starts', source: file?.source });
    if (!file) return null;
    const sheet = readCue(file.data);
    const own = context.name.toLowerCase();
    const index = sheet.files.findIndex((f) => baseName(f.name).toLowerCase() === own);
    const spans = index < 0 ? [] : spansOf(sheet, index, count * SECTOR);
    let end = 0;
    for (const s of spans) {
        if (s.gapAt < end || s.at < s.gapAt || s.end <= s.at || s.at % SECTOR || s.gapAt % SECTOR) {
            warnings.push(`Its cue sheet, ${file.source}, isn’t used: track ${s.track.number} doesn’t fit where it says.`);
            return null;
        }
        end = s.end;
    }
    return spans.length ? spans : null;
}

const bcd = (v: number) => ((v & 15) < 10 && v >> 4 < 10 ? (v >> 4) * 10 + (v & 15) : NaN);
/** A sector's address as a count of sectors from 0:00.00; NaN when it isn't one. */
function addressAt(data: Uint8Array, at: number): number {
    const [minutes, seconds, frames] = [bcd(data[at + 12]), bcd(data[at + 13]), bcd(data[at + 14])];
    return seconds < 60 && frames < SECOND ? (minutes * 60 + seconds) * SECOND + frames : NaN;
}
const two = (v: number) => String(v).padStart(2, '0');
const timeOf = (address: number) => `${two(Math.floor(address / SECOND / 60))}:${two(Math.floor(address / SECOND) % 60)}.${two(address % SECOND)}`;

const SUBMODE: BitPart[] = [
    [0, 1, 'Ends a record', 'End of Record (EOR)', 'Set in each volume descriptor, and in a file’s last sector.'],
    [1, 1, 'Video', 'Video', 'The sector holds video.'],
    [2, 1, 'Audio', 'Audio', 'The sector holds compressed sound (ADPCM).'],
    [3, 1, 'Data', 'Data', 'The sector holds data. PlayStation’s videos say this too.'],
    [4, 1, 'Trigger', 'Trigger', 'For the program: it’s told when this sector is read.'],
    [5, 1, 'Form 2', 'Form2', 'The sector gives up its error correction for 276 more bytes of data.'],
    [6, 1, 'Real time', 'Real Time (RT)', 'Better skipped than read again when it’s damaged, so that playing doesn’t stop.'],
    [7, 1, 'Ends a file', 'End of File (EOF)', 'The last sector of a file or folder.'],
];
const CODING: BitPart[] = [
    [0, 2, 'Channels', 'Mono/Stereo', 'One, or two for stereo.', { 0: 'Mono', 1: 'Stereo' }],
    [2, 2, 'Sample rate', 'Sample Rate', 'How many samples each second has.', { 0: '37,800 Hz', 1: '18,900 Hz' }],
    [4, 2, 'Bits per sample', 'Bits per Sample', 'How many bits each sample is packed into.', { 0: '4', 1: '8' }],
    [6, 1, 'Emphasis', 'Emphasis', 'Its high notes were made louder, and the player is to turn them down.'],
];

const isForm2 = (data: Uint8Array, at: number) => (data[at + 18] & 0x20) !== 0;
const u32 = (data: Uint8Array, at: number) => (data[at] | (data[at + 1] << 8) | (data[at + 2] << 16) | (data[at + 3] << 24)) >>> 0;

/** What's wrong with some sectors: how many, and the first. */
class Tally {
    count = 0;
    first = 0;
    add(sector: number): void {
        if (!this.count++) this.first = sector;
    }
}

interface Track extends Run {
    /** Bytes of data per sector in what's taken out: 2,048, or 2,336 from a mode 2 track that isn't CD-ROM XA's. */
    kept: number;
    form2: number;
}

/** The tracks in words, those that are the same together: “data (mode 1), 12 of audio”. */
function tracksOf(kinds: string[]): string {
    const counts = new Map<string, number>();
    for (const k of kinds) counts.set(k, (counts.get(k) ?? 0) + 1);
    return [...counts].map(([k, c]) => (c > 1 ? `${n(c)} of ${k}` : k)).join(', ');
}

const checked = (stored: number, right: boolean) => `${h(stored, 8)} (${right ? 'matches' : 'doesn’t match'})`;

/** A data sector's parts. */
function sectorParts(data: Uint8Array, at: number, mode: number, formless: boolean, spacing: number): Field[] {
    const r = new FieldReader(data, at);
    const bytes = (name: string, term: string | undefined, size: number, note?: string, value = bytesLabel(size)) => {
        r.push(field(name, r.at, size, value, note, term));
        r.at += size;
    };
    const zeros = (from: number, size: number) => data.subarray(from, from + size).every((b) => !b);
    const edcField = (from: number, optional: boolean, note: string) => {
        const stored = u32(data, r.at);
        r.push(field('Checksum', r.at, 4, optional && !stored ? 'None' : checked(stored, edc(data, from, r.at) === stored), note, 'EDC', h(stored, 8)));
        r.at += 4;
    };
    const ecc = (xa: boolean) => {
        const right = eccMatches(data, at, xa) ? 'Matches' : 'Doesn’t match';
        const note = `With the other part, it lets a drive put damaged bytes right.${xa ? ' Worked out as if the header were zeros.' : ''}`;
        bytes('Error correction, first part', 'P-Parity', 172, note, right);
        bytes('Error correction, second part', 'Q-Parity', 104, 'Over the data and the first part, in another order, so that each can fix what the other can’t.', right);
    };
    bytes('Start mark', 'Sync', 12, '00, ten FFs and 00, which tell a drive where a data sector starts.', syncAt(data, at) ? '00 FF … FF 00' : 'Damaged');
    r.group(
        'Header',
        'Header',
        () => {
            const address = addressAt(data, at);
            for (const [name, term, note] of [
                ['Minutes', 'A-MIN', 'In BCD: its hexadecimal digits are read as decimal ones.'],
                ['Seconds', 'A-SEC', 'From 0 to 59, in BCD.'],
                ['Frames', 'A-FRAC', 'From 0 to 74, in BCD: there are 75 sectors per second.'],
            ])
                r.u8(name, term, { note, show: (v) => (Number.isNaN(bcd(v)) ? `Not a number in BCD (${h(v, 2)})` : bcd(v)) });
            r.pick('Mode', 'Sector Mode', 1, { 0: 'Empty', 1: 'Data, with error correction', 2: 'Data without it, or CD-ROM XA’s forms' }, 'How the rest of the sector is laid out: 0, 1 or 2.');
            return `${Number.isNaN(address) ? 'No valid address' : timeOf(address)}, mode ${data[at + 15]}`;
        },
        'Where on the disc the sector is, as playing time, and what kind it is.'
    );
    if (mode === 0) bytes('Empty', undefined, FORMLESS_DATA, 'A mode 0 sector is all zeros.', zeros(r.at, FORMLESS_DATA) ? 'Zeros' : 'Not all zeros');
    else if (mode === 1) {
        bytes('Data', 'User Data', DATA, 'What an .iso keeps of the sector.');
        edcField(at, false, 'A CRC of everything before it, to find errors by.');
        bytes('Not used', 'Intermediate', 8, 'Always zeros.', zeros(r.at, 8) ? 'Zeros' : 'Not zeros');
        ecc(false);
    } else if (mode === 2 && !formless) {
        const form2 = isForm2(data, at);
        for (const [name, term] of [
            ['Subheader', 'Sub-Header'],
            ['Subheader, again', 'Copy of Sub-Header'],
        ])
            r.group(
                name,
                term,
                () => {
                    r.u8('File number', 'File Number (FN)', { note: 'Tells this file’s sectors from another’s that alternate with them.' });
                    r.u8('Channel', 'Channel Number (CN)', { note: 'Tells the streams in one file apart, such as a song in several languages.' });
                    const submode = r.u8At(r.at);
                    r.bits('Kind', 'Submode (SM)', 1, SUBMODE, 'What the sector holds.');
                    if (submode & 4 && form2)
                        r.bits(
                            'Sound',
                            'Codinginfo (CI)',
                            1,
                            CODING,
                            'How the sound is packed.',
                            (v) => `${v & 3 ? 'Stereo' : 'Mono'}, ${v & 12 ? '18,900' : '37,800'} Hz, ${v & 0x30 ? 8 : 4} bits per sample`
                        );
                    else r.u8('Sound', 'Codinginfo (CI)', { note: 'How the sound is packed. Not used in a sector without any.' });
                    return `File ${data[r.at - 4]}, channel ${data[r.at - 3]}, form ${form2 ? 2 : 1}`;
                },
                name === 'Subheader' ? 'What CD-ROM XA adds: which file and stream the sector is part of, and its form.' : 'Kept twice, as a form 2 sector has nothing else to fix it by.'
            );
        if (form2) {
            bytes('Data', 'Data', FORM2_DATA, 'Sound or video, mostly. An .iso has no room for it all: it keeps the first 2,048 bytes.');
            edcField(at + 16, true, 'A CRC of the subheader and data, which may be left out.');
        } else {
            bytes('Data', 'Data', DATA, 'What an .iso keeps of the sector.');
            edcField(at + 16, false, 'A CRC of the subheader and data, to find errors by.');
            ecc(true);
        }
    } else bytes('Data', 'User Data', FORMLESS_DATA, 'All of it is data, with no codes to find or fix errors by.');
    if (spacing > SECTOR) bytes('Subchannels', undefined, spacing - SECTOR, 'What the disc records beside each sector: where in which track it is, and on some discs text or pictures.');
    return r.fields;
}

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffCdRaw(data)) throw new Error('This isn’t a raw CD image: it doesn’t start with a data sector’s sync pattern (00, ten FFs, 00) and a mode from 0 to 2.');
        const spacing = sectorSpacing(data);
        const count = Math.floor(data.length / spacing);
        if (!count) throw new Error('This isn’t a raw CD image: it’s smaller than one sector.');
        const warnings: string[] = [];
        const modes: Modes = new Int16Array(count);
        for (let i = 0; i < count; i++) modes[i] = syncAt(data, i * spacing) ? data[i * spacing + 15] : AUDIO;

        const bad = { header: new Tally(), address: new Tally(), subheader: new Tally(), edc: new Tally(), ecc: new Tally(), empty: new Tally(), unused: new Tally() };
        const base = (context.name ?? 'disc').replace(/\.[^.]*$/, '') || 'disc';
        const links: Link[] = [];
        const spans = spacing === SECTOR ? fromCue(context, base, count, links, warnings) : null;
        const runs = spans ? cutAt(runsOf(modes), spans) : runsOf(modes);
        const entries: Entry[] = [];
        const fields: Field[] = [];
        const listed = { fields: 20_000, files: 3_000 };
        const kinds: string[] = [];
        const holds: string[] = [];
        let form2Total = 0;
        const totals = { data: runs.filter((r) => !r.audio).length, audio: runs.filter((r) => r.audio).length };
        const numbers = { data: 0, audio: 0 };
        // Its entry's name: the track's, or numbered when there are more like it.
        const named = (kind: 'data' | 'audio', extension: string, { track, gap }: Run) =>
            track
                ? trackName(track, extension).replace(/(\.\w+)$/, gap ? ' (gap before it)$1' : '$1')
                : `${base} (${kind}${++numbers[kind] && totals[kind] > 1 ? ` ${numbers[kind]}` : ''}).${extension}`;

        for (const run of runs) {
            const { from, to } = run;
            const [offset, length] = [from * spacing, (to - from) * spacing];
            const where = `sectors ${n(from)} to ${n(to - 1)}`;
            const { track: cue, gap } = run;
            const called = (kind: string) => (cue ? `${gap ? 'Gap before track' : 'Track'} ${cue.number}, ${where}` : `${kind}, ${where}`);
            if (cue && !gap && (cue.type === 'AUDIO') !== run.audio)
                warnings.push(
                    `The cue sheet says track ${cue.number} is ${cue.type === 'AUDIO' ? 'audio' : 'data'}, but sectors ${n(from)} to ${n(to - 1)} hold ${run.audio ? 'no data sectors' : 'data'}.`
                );
            if (run.audio) {
                let samples = data.subarray(offset, offset + length);
                if (spacing > SECTOR) {
                    samples = new Uint8Array((to - from) * SECTOR);
                    for (let i = from; i < to; i++) samples.set(data.subarray(i * spacing, i * spacing + SECTOR), (i - from) * SECTOR);
                }
                const silent = isSilent(samples);
                const time = timeOf(to - from);
                fields.push(
                    field(
                        called('Audio'),
                        offset,
                        length,
                        `${cue ? 'audio, ' : ''}${time}${silent ? ', silent' : ''}${cue?.title && !gap ? `, “${cue.title}”` : ''}`,
                        'CD audio: 588 samples per sector, 16-bit stereo at 44,100 Hz, with nothing around them. Only the .cue file says where one track ends and the next starts.',
                        'Audio Track'
                    )
                );
                if (!gap) kinds.push(cue ? 'audio' : `audio (${time})`);
                // The gap before a track is mostly silence; some discs hide a song there.
                else if (silent) continue;
                const name = named('audio', 'wav', run);
                const sound = soundOf(samples);
                entries.push({ name, label: name, offset, size: sound.length, data: sound, meta: { Sectors: `${n(from)}–${n(to - 1)}`, Kind: silent ? 'Audio, silent' : 'Audio' } });
                continue;
            }

            // Mode 2 is CD-ROM XA's when any sector has its subheader twice (and isn't only zeros).
            const formless = run.mode === 2 && !isXa(data, offset + 16, to - from, spacing, (i) => modes[from + i] === 2);
            const track: Track = { ...run, kept: formless ? FORMLESS_DATA : DATA, form2: 0 };
            const out = new Uint8Array((to - from) * track.kept);
            let expected = NaN;
            for (let i = from; i < to; i++) {
                const at = i * spacing;
                const mode = modes[i];
                const known = mode >= 0 && mode <= 2;
                // A sector whose header is damaged is read as the track's others are.
                const as = known ? mode : run.mode;
                if (!known) bad.header.add(i);
                else {
                    const address = addressAt(data, at);
                    if (Number.isNaN(address) || (!Number.isNaN(expected) && address !== expected)) bad.address.add(i);
                    expected = Number.isNaN(address) ? expected : address;
                }
                expected++;
                const start = at + (as === 2 && !formless ? 24 : 16);
                if (as !== 0) out.set(data.subarray(start, start + track.kept), (i - from) * track.kept);
                if (as === 0) {
                    for (let p = at + 16; p < at + SECTOR; p++)
                        if (data[p]) {
                            bad.empty.add(i);
                            break;
                        }
                } else if (as === 1) {
                    if (edc(data, at, at + 2064) !== u32(data, at + 2064)) bad.edc.add(i);
                    else if (!eccMatches(data, at, false)) bad.ecc.add(i);
                    if (u32(data, at + 2068) | u32(data, at + 2072)) bad.unused.add(i);
                } else if (!formless) {
                    if (!twice(data, at + 16)) bad.subheader.add(i);
                    if (isForm2(data, at)) {
                        track.form2++;
                        const stored = u32(data, at + 2348);
                        if (stored && edc(data, at + 16, at + 2348) !== stored) bad.edc.add(i);
                    } else if (edc(data, at + 16, at + 2072) !== u32(data, at + 2072)) bad.edc.add(i);
                    else if (!eccMatches(data, at, true)) bad.ecc.add(i);
                }
            }
            form2Total += track.form2;
            const kind = run.mode === 0 ? 'mode 0, empty' : run.mode === 1 ? 'mode 1' : formless ? 'mode 2' : 'mode 2, CD-ROM XA';
            const list = new Listed('More sectors', undefined, listed);
            for (let i = from; i < to; i++) {
                const at = i * spacing;
                const as = modes[i] >= 0 && modes[i] <= 2 ? modes[i] : run.mode;
                const address = addressAt(data, at);
                const value = `${modes[i] === AUDIO ? 'No start mark' : Number.isNaN(address) ? 'No valid address' : timeOf(address)}${as === 2 && !formless ? `, form ${isForm2(data, at) ? 2 : 1}` : ''}`;
                list.add(field(`Sector ${n(i)}`, at, spacing, value, 'By its place on the disc: its address and, on CD-ROM XA, its form.', 'Sector'), () =>
                    sectorParts(data, at, as, formless, spacing)
                );
            }
            Object.assign(listed, list.spare);
            const address = addressAt(data, offset);
            fields.push({
                ...field(
                    called('Data'),
                    offset,
                    length,
                    `${kind}${Number.isNaN(address) ? '' : `, from ${timeOf(address)}`}`,
                    'Sectors with data in them, each with its address and codes to find errors by.',
                    'Digital Data Track'
                ),
                children: list.fields,
            });
            // A gap has nothing of its own to take out.
            if (gap) continue;
            kinds.push(`data (${kind})`);
            if (run.mode === 0) continue;
            const inner = detect(out, null);
            const name = named('data', inner.id === 'iso' ? 'iso' : 'bin', run);
            holds.push(inner.id === 'raw' ? 'Unrecognized data' : inner.name);
            entries.push({ name, label: name, offset, size: out.length, data: out, meta: { Sectors: `${n(from)}–${n(to - 1)}`, Kind: `Data, ${kind}` } });
        }

        const say = (tally: Tally, one: string, many: string, why: string) => {
            if (tally.count) warnings.push(`${plural(tally.count, 'sector')} ${tally.count === 1 ? one : many} (${tally.count > 1 ? 'the first is ' : ''}sector ${n(tally.first)}): ${why}`);
        };
        say(bad.header, 'has a damaged start mark or mode', 'have a damaged start mark or mode', 'read as the ones around them are.');
        say(
            bad.address,
            'has an address that doesn’t follow the one before',
            'have an address that doesn’t follow the one before',
            'sectors are missing or out of order, or the image was put together from several.'
        );
        say(bad.subheader, 'has two copies of its subheader that differ', 'have two copies of their subheader that differ', 'the first is read.');
        say(bad.edc, 'doesn’t match its checksum', 'don’t match their checksums', 'damaged, changed after the disc was made, or bad on purpose, as some copy protections have them.');
        say(
            bad.ecc,
            'has error correction codes that don’t match its data',
            'have error correction codes that don’t match their data',
            'its checksum is right, so the codes themselves were changed, or something is hidden in them.'
        );
        say(bad.empty, 'says it’s empty (mode 0) but isn’t all zeros', 'say they’re empty (mode 0) but aren’t all zeros', 'data may be hidden there.');
        say(bad.unused, 'has something in the 8 bytes that should be zeros', 'have something in the 8 bytes that should be zeros', 'data may be hidden there.');

        const firstAddress = addressAt(data, 0);
        return {
            title: 'Raw CD image',
            summary: [
                ['Sectors', `${n(count)} of ${n(spacing)} bytes${spacing > SECTOR ? ', subchannels included' : ''}`],
                ['Playing time', timeOf(count)],
                ['Tracks', tracksOf(kinds)],
                ...(holds.length ? [['Holds', holds.join(', ')] as [string, string]] : []),
                ...(form2Total ? [['Form 2', `${plural(form2Total, 'sector')} of 2,324 bytes, as sound and video use, cut to 2,048 in the .iso`] as [string, string]] : []),
                ...(Number.isNaN(firstAddress) || firstAddress === FIRST ? [] : [['Starts at', `${timeOf(firstAddress)}, so it isn’t the disc’s first track`] as [string, string]]),
            ],
            fields,
            entries,
            end: count * spacing,
            links,
            wanted: spans || !links.length || !runs.some((r) => r.audio) ? undefined : `Open ${base}.cue as well, to tell its audio tracks apart.`,
            warnings,
        };
    },
};

export default parser;
