import { bytesLabel, field } from '../../core/bytes';
import { FieldReader, n, plural, quoted, type BitPart } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { Field, FormatParser } from '../../core/types';
import { eventField, readEvent, variableLength } from './event-fields';
import { readSmf, type Smf } from './smf';
import { songPreview } from './song-preview';

/**
 * Standard MIDI files (.mid): see smf.ts. Shown as its chunks and every event
 * in them, a summary of its tracks, a piano roll, and a rendering by
 * .chimera's small synthesizer. The fields' terms are the specification's own
 * (Standard MIDI Files 1.0), and the MIDI 1.0 specification's for the events.
 */

const FORMATS = ['0: one track', '1: tracks played together', '2: tracks played apart'];
const time = (seconds: number) => {
    const s = Math.round(seconds);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Ticks in words, and in beats when that's how the file counts. */
const ticksOf = (division: Smf['division']) => (v: number) => {
    const ticks = plural(v, 'tick');
    if (!('ticksPerBeat' in division) || !division.ticksPerBeat || !v) return ticks;
    const beats = Number((v / division.ticksPerBeat).toPrecision(3));
    return `${ticks} (${beats === 1 ? '1 beat' : `${n(beats)} beats`})`;
};

const FRAMES: BitPart[] = [
    [7, 1, 'Counted in', 'format', 'Whether time is counted in beats or in a film’s frames.', { 0: 'Beats', 1: 'Frames' }],
    [0, 7, 'Frames per second', 'negative SMPTE format', 'Stored as a negative number. 29 means 30 with some numbers skipped, as American television counts.', (v) => String(128 - v)],
];

/** The header's fields. */
function headerField(data: Uint8Array, headerSize: number, frames: boolean): Field {
    const r = new FieldReader(data, 0);
    return r.group(
        'Header (MThd)',
        'Header Chunk',
        () => {
            r.fixed('ID', 'type', 4, 'Four letters that mark the header, and the start of a MIDI file.');
            r.big('Size', 'length', 4, { show: bytesLabel, note: 'How much of the header follows. Every number in a MIDI file has its most significant byte first.' });
            r.big('Format', 'format', 2, { show: (v) => FORMATS[v] ?? `${v}: not one there is`, note: 'How the tracks go together.' });
            r.big('Tracks', 'ntrks', 2, { note: 'How many tracks follow.' });
            if (frames)
                r.group(
                    'Time',
                    'division',
                    () => {
                        r.bits('Frames', undefined, 1, FRAMES, 'The top bit says that time is counted in frames of film, and the rest how many a second has.', (v) => `${256 - v} per second`);
                        r.u8('Ticks per frame', 'ticks per frame', { note: 'How many ticks, which every delay is counted in, a frame has.' });
                    },
                    'What the delays between events are counted in.'
                );
            else
                r.big('Ticks per beat', 'division', 2, {
                    note: 'Every delay between events is counted in ticks. This is how many a beat (a quarter note) has, and tempo events say how long a beat lasts.',
                });
            if (headerSize > 6) r.bytes('More header', undefined, headerSize - 6, 'Not in the 1.0 specification, so players skip it.');
        },
        'What the whole file is.'
    )!;
}

/** A track's events, each with the delay before it, as far as they can be read. */
function trackFields(data: Uint8Array, at: number, length: number, division: Smf['division'], room: { fields: number; files: number }): { fields: Field[]; spare: { fields: number; files: number } } {
    const r = new FieldReader(data, at);
    r.fixed('ID', 'type', 4, 'Four letters that mark a track.');
    r.big('Size', 'length', 4, { show: bytesLabel, note: 'How much of the track follows.' });
    const end = at + length;
    const ticks = ticksOf(division);
    const list = new Listed('More events', 'MTrk event', room);
    let p = r.at;
    let tick = 0;
    let running = 0;
    while (p < end) {
        const e = new FieldReader(data, p);
        const delay = variableLength(e, end, 'Wait', ticks, 'How long after the event before it this one happens. Events with no wait happen at once.');
        const said = delay === null ? null : readEvent(e, end, { xmidi: false, ticks, running });
        if (delay === null || !said) break;
        tick += delay;
        const status = data[p + (e.fields[0]?.length ?? 1)];
        if (!said.leftOut) running = status < 0xf0 ? status : 0;
        const made = eventField(e, p, said);
        made.facts = [['When', ticks(tick)], ...(made.facts ?? [])];
        const { children, ...whole } = made;
        list.add(whole, () => children ?? []);
        p = e.at;
        if (said.last) break;
    }
    const fields = [...r.fields, ...list.fields];
    if (p < end) fields.push(field('Not read', p, end - p, bytesLabel(end - p), 'Players stop before this: the track has ended, or what’s here isn’t an event.'));
    return { fields, spare: list.spare };
}

const otherChunk = (data: Uint8Array, at: number, end: number): Field =>
    field('Other chunks', at, end - at, bytesLabel(end - at), `Not a track, so players skip it. It starts with ${quoted(String.fromCharCode(...data.subarray(at, at + 4)))}.`);

const parser: FormatParser = {
    parse(data) {
        const smf = readSmf(data);
        if (typeof smf === 'string') throw new Error(`This isn't a MIDI file. ${smf}`);
        const headerSize = (data[4] << 24) | (data[5] << 16) | (data[6] << 8) | data[7];
        const division = 'ticksPerBeat' in smf.division ? `${smf.division.ticksPerBeat} ticks per beat` : `${smf.division.fps} frames per second, ${smf.division.ticksPerFrame} ticks per frame`;
        const notes = smf.song.events.filter((e) => e.status >> 4 === 0x9 && e.b > 0);
        const channels = new Set(notes.map((e) => (e.status & 15) + 1));

        const fields: Field[] = [headerField(data, headerSize, 'fps' in smf.division)];
        let room = { fields: 40_000, files: 20_000 };
        for (const [i, t] of smf.tracks.entries()) {
            const inside = trackFields(data, t.at, t.length, smf.division, room);
            room = inside.spare;
            fields.push({
                name: `Track ${i + 1}${t.name ? `: ${quoted(t.name)}` : ''}`,
                offset: t.at,
                length: t.length,
                value: plural(t.events, 'event'),
                note: 'What’s played, as events in order, each after a wait.',
                term: 'Track Chunk',
                children: inside.fields,
            });
        }
        // Chunks that aren't tracks, which the specification says to skip.
        const known = [...fields].sort((x, y) => x.offset - y.offset);
        let p = 0;
        for (const f of known) {
            if (f.offset > p) fields.push(otherChunk(data, p, f.offset));
            p = Math.max(p, f.offset + f.length);
        }
        if (p < Math.min(smf.end, data.length)) fields.push(otherChunk(data, p, Math.min(smf.end, data.length)));
        fields.sort((x, y) => x.offset - y.offset);

        return {
            title: 'Music (MIDI)',
            summary: [
                ['Format', FORMATS[smf.format] ?? `${smf.format}`],
                ['Tracks', `${smf.tracks.length}`],
                ['Length', time(smf.song.length)],
                [
                    'Notes',
                    `${notes.length.toLocaleString('en-US')} on ${channels.size} channel${channels.size === 1 ? '' : 's'}${channels.size ? ` (${[...channels].sort((a, b) => a - b).join(', ')})` : ''}`,
                ],
                ['Time', `${division}${smf.tempos ? `, ${smf.tempos} tempo change${smf.tempos === 1 ? '' : 's'}` : ''}`],
            ],
            fields,
            preview: songPreview(smf.song),
            end: smf.end,
            warnings: smf.problems,
        };
    },
};

export default parser;
