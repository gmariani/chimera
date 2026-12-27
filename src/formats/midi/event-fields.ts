import { FieldReader, glimpse, h, n, plural, quoted, textOf, type BitPart } from '../../core/field-reader';
import type { Field } from '../../core/types';

/**
 * MIDI's events as fields: what each says, byte by byte. For MIDI files, and
 * for XMIDI, whose events are MIDI's with a few differences, and which has
 * controllers of its own. The terms are the names in the MIDI 1.0 specification (MIDI
 * Manufacturers Association), and for XMIDI's own controllers those in the
 * XMIDI specification (Miles Design, release 1.02).
 */

const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
/** A note by name: 60 is C4, middle C. */
const noteName = (v: number) => `${NOTES[v % 12]}${Math.floor(v / 12) - 1}`;

/** The controllers in common use: their name, and what a value does. */
const CONTROLLERS: Record<number, [name: string, note: string]> = {
    0: ['Bank Select', 'Which bank of instruments the next instrument change picks from.'],
    1: ['Modulation Wheel', 'How much the sound wavers: 0 is not at all.'],
    2: ['Breath Controller', 'How hard the player is blowing.'],
    4: ['Foot Controller', 'How far down the pedal is.'],
    5: ['Portamento Time', 'How long the glide from one note to the next takes.'],
    6: ['Data Entry', 'The value for the setting that the controllers before it picked.'],
    7: ['Channel Volume', 'How loud the channel is, from 0 to 127.'],
    8: ['Balance', 'How the sound is split between left and right: 64 is even.'],
    10: ['Pan', 'Where the sound comes from: 0 is left, 64 the middle and 127 right.'],
    11: ['Expression', 'How loud the channel is, as a share of its volume.'],
    64: ['Sustain Pedal', 'From 64 up, notes ring on after they’re let go.'],
    65: ['Portamento On/Off', 'From 64 up, each note glides to the next.'],
    66: ['Sostenuto', 'From 64 up, the notes held now ring on.'],
    67: ['Soft Pedal', 'From 64 up, notes are softer.'],
    91: ['Reverb Depth', 'How much the sound echoes, as in a room.'],
    93: ['Chorus Depth', 'How much the sound is thickened, as if several played it.'],
    98: ['Non-Registered Parameter (low)', 'Picks one of the synthesizer’s own settings.'],
    99: ['Non-Registered Parameter (high)', 'Picks one of the synthesizer’s own settings.'],
    100: ['Registered Parameter (low)', 'Picks a setting for the data entry controller to change.'],
    101: ['Registered Parameter (high)', 'Picks a setting for the data entry controller to change.'],
    120: ['All Sound Off', 'Silences the channel at once.'],
    121: ['Reset All Controllers', 'Puts the channel’s controllers back as they started.'],
    123: ['All Notes Off', 'Lets go of every note on the channel.'],
};
/** XMIDI's own. */
const XMIDI_CONTROLLERS: Record<number, [name: string, note: string]> = {
    110: ['Channel Lock', 'From 64 up, takes one of the sound card’s channels for this music alone. Below, gives it back.'],
    111: ['Channel Lock Protect', 'From 64 up, keeps other music from taking the channel.'],
    112: ['Voice Protect', 'From 64 up, keeps the channel’s notes from being cut off when the card runs out of voices.'],
    113: ['Timbre Protect', 'From 64 up, keeps the channel’s instrument loaded.'],
    114: ['Patch Bank Select', 'Which bank of instruments the next instrument change picks from.'],
    115: ['Indirect Controller Prefix', 'The next controller’s value comes from the game, not from here.'],
    116: ['For Loop', 'A loop starts here. This is how many times it plays, and 0 is forever.'],
    117: ['Next/Break', 'The loop ends here. From 64 up it goes round again, and below 64 it stops looping.'],
    118: ['Clear Beat/Bar Count', 'Starts counting beats and bars from here.'],
    119: ['Callback Trigger', 'Tells the game that the music has reached this place, with a number for which.'],
    120: ['Sequence Branch Index', 'Marks a place that the game can jump to, by this number.'],
};

/** General MIDI's instruments, by program number from 0. */
const GENERAL_MIDI = (
    'Acoustic grand piano|Bright acoustic piano|Electric grand piano|Honky-tonk piano|Electric piano 1|Electric piano 2|Harpsichord|Clavinet|' +
    'Celesta|Glockenspiel|Music box|Vibraphone|Marimba|Xylophone|Tubular bells|Dulcimer|' +
    'Drawbar organ|Percussive organ|Rock organ|Church organ|Reed organ|Accordion|Harmonica|Tango accordion|' +
    'Nylon guitar|Steel guitar|Jazz guitar|Clean electric guitar|Muted electric guitar|Overdriven guitar|Distortion guitar|Guitar harmonics|' +
    'Acoustic bass|Fingered bass|Picked bass|Fretless bass|Slap bass 1|Slap bass 2|Synth bass 1|Synth bass 2|' +
    'Violin|Viola|Cello|Contrabass|Tremolo strings|Pizzicato strings|Orchestral harp|Timpani|' +
    'String ensemble 1|String ensemble 2|Synth strings 1|Synth strings 2|Choir aahs|Voice oohs|Synth voice|Orchestra hit|' +
    'Trumpet|Trombone|Tuba|Muted trumpet|French horn|Brass section|Synth brass 1|Synth brass 2|' +
    'Soprano sax|Alto sax|Tenor sax|Baritone sax|Oboe|English horn|Bassoon|Clarinet|' +
    'Piccolo|Flute|Recorder|Pan flute|Blown bottle|Shakuhachi|Whistle|Ocarina|' +
    'Square lead|Sawtooth lead|Calliope lead|Chiff lead|Charang lead|Voice lead|Fifths lead|Bass and lead|' +
    'New age pad|Warm pad|Polysynth pad|Choir pad|Bowed pad|Metallic pad|Halo pad|Sweep pad|' +
    'Rain|Soundtrack|Crystal|Atmosphere|Brightness|Goblins|Echoes|Sci-fi|' +
    'Sitar|Banjo|Shamisen|Koto|Kalimba|Bagpipe|Fiddle|Shanai|' +
    'Tinkle bell|Agogo|Steel drums|Woodblock|Taiko drum|Melodic tom|Synth drum|Reverse cymbal|' +
    'Guitar fret noise|Breath noise|Seashore|Bird tweet|Telephone ring|Helicopter|Applause|Gunshot'
).split('|');

const META: Record<number, [name: string, term: string, note: string]> = {
    0x00: ['Number', 'Sequence Number', 'The number of this sequence.'],
    0x01: ['Text', 'Text Event', 'Text about the music.'],
    0x02: ['Copyright', 'Copyright Notice', 'Who the music belongs to.'],
    0x03: ['Name', 'Sequence/Track Name', 'What the track is called.'],
    0x04: ['Instrument’s name', 'Instrument Name', 'What instrument the track is for.'],
    0x05: ['Lyric', 'Lyric', 'Words to be sung here.'],
    0x06: ['Marker', 'Marker', 'A name for this place in the music.'],
    0x07: ['Cue', 'Cue Point', 'What happens on screen or stage at this place.'],
    0x20: ['Channel for text', 'MIDI Channel Prefix', 'Which channel the text events that follow are about.'],
    0x21: ['Port', 'MIDI Port', 'Which of the computer’s MIDI outputs the track is for.'],
    0x2f: ['End', 'End of Track', 'The music ends here.'],
    0x51: ['Tempo', 'Set Tempo', 'How long each beat lasts from here on.'],
    0x54: ['Start time', 'SMPTE Offset', 'The time in the film at which the track starts.'],
    0x58: ['Time signature', 'Time Signature', 'How many beats a bar has, and which note makes a beat.'],
    0x59: ['Key signature', 'Key Signature', 'How many sharps or flats the key has, and whether it’s minor.'],
    0x7f: ['For the program that made it', 'Sequencer-Specific', 'Something for the program that made the file, not for players.'],
};
/** How many bytes of values a channel message has, and what it is, by the top half of its status. */
const MESSAGES: Record<number, { name: string; term: string; note: string; size: 1 | 2 }> = {
    0x8: { name: 'Note off', term: 'Note Off', note: 'Lets go of a note.', size: 2 },
    0x9: { name: 'Note', term: 'Note On', note: 'Strikes a note.', size: 2 },
    0xa: { name: 'Pressure on a note', term: 'Polyphonic Key Pressure', note: 'How hard a held key is being pressed.', size: 2 },
    0xb: { name: 'Controller', term: 'Control Change', note: 'Changes one of the channel’s settings.', size: 2 },
    0xc: { name: 'Instrument', term: 'Program Change', note: 'Picks the instrument the channel plays.', size: 1 },
    0xd: { name: 'Pressure', term: 'Channel Pressure', note: 'How hard the channel’s keys are being pressed.', size: 1 },
    0xe: { name: 'Pitch bend', term: 'Pitch Bend Change', note: 'Bends the channel’s notes up or down.', size: 2 },
};
const STATUS: BitPart[] = [
    [4, 4, 'Kind', 'Status', 'What the event does.', (v) => MESSAGES[v]?.name ?? n(v)],
    [0, 4, 'Channel', 'Channel', 'Which of the 16 channels it’s for. Each plays one instrument at a time, and it’s stored as one less.', (v) => `${v + 1}`],
];

/** A MIDI variable-length number at the reader, as a field; null when it doesn't end by `end`, or in 4 bytes. */
export function variableLength(r: FieldReader, end: number, name: string, show: (v: number) => string, note: string): number | null {
    let value = 0;
    for (let i = 0; i < 4 && r.at + i < end; i++) {
        const v = r.u8At(r.at + i);
        value = value * 128 + (v & 0x7f);
        if (v & 0x80) continue;
        r.push({ name, offset: r.at + r.shift, length: i + 1, value: show(value), note, term: 'variable-length quantity', raw: String(value) });
        r.at += i + 1;
        return value;
    }
    return null;
}

/** What an event says, for the field it's in. */
export interface EventSaid {
    name: string;
    value: string;
    note: string;
    term: string;
    /** Its status byte is left out: it's the last one's again. */
    leftOut?: boolean;
    /** It's the end-of-track event. */
    last?: boolean;
}

/**
 * The event at the reader, its bytes as fields; null when it can't be read (it runs past `end`, or isn't one MIDI has).
 * `running` is the status byte of the last channel message, for a MIDI file's events that leave their own out.
 */
export function readEvent(r: FieldReader, end: number, { xmidi, ticks, running = 0 }: { xmidi: boolean; ticks: (v: number) => string; running?: number }): EventSaid | null {
    if (r.at >= end) return null;
    const own = r.u8At(r.at);
    const leftOut = own < 0x80 && running >= 0x80;
    const status = leftOut ? running : own;
    const message = MESSAGES[status >> 4];
    if (message) {
        if (r.at + (leftOut ? 0 : 1) + message.size > end) return null;
        if (!leftOut) r.bits('Event', 'Status byte', 1, STATUS, 'The top bit is always set, which tells it apart from a value.', (v) => `${message.name}, channel ${(v & 15) + 1}`);
        const channel = `channel ${(status & 15) + 1}`;
        const said = (value: string, more: Partial<EventSaid> = {}): EventSaid => ({
            name: message.name,
            value: `${value}, ${channel}`,
            note: message.note,
            term: message.term,
            ...(leftOut ? { leftOut } : {}),
            ...more,
        });
        const a = r.u8At(r.at);
        const b = r.u8At(r.at + 1);
        switch (status >> 4) {
            case 0x8:
            case 0x9: {
                r.u8('Note', 'Key number', { show: noteName, note: 'Which note, counted in semitones. 60 is middle C.' });
                r.u8('Strength', 'Velocity', { show: (v) => `${v} of 127`, note: status >> 4 === 9 ? 'How hard the note is struck. 0 lets it go instead.' : 'How fast the key is let go.' });
                if (status >> 4 === 0x8) return said(noteName(a));
                const length = xmidi ? variableLength(r, end, 'Length', ticks, 'How long the note lasts. MIDI has no such value: it lets go of notes with an event of their own.') : null;
                if (xmidi && length === null) return null;
                if (b === 0) return said(noteName(a), { name: 'Note off', note: 'Lets go of a note: striking one with no strength at all means that.' });
                return said(length === null ? noteName(a) : `${noteName(a)} for ${ticks(length)}`);
            }
            case 0xb: {
                const xmidis = xmidi ? XMIDI_CONTROLLERS[a] : undefined;
                const [name, note] = xmidis ?? CONTROLLERS[a] ?? [`Controller ${a}`, 'What it does is up to the synthesizer.'];
                r.u8('Setting', 'Control number', { show: () => name, note: xmidis ? 'Which setting to change. This one is XMIDI’s own.' : 'Which setting to change.' });
                r.u8('Value', 'Control value', { note });
                return said(`${name} ${b}`);
            }
            case 0xc:
                // XMIDI's is its driver's own numbering (the MT-32's, or a bank of the game's), and channel 10's a set of drums.
                if (xmidi || (status & 15) === 9) {
                    r.u8('Instrument', 'Program number', { note: 'Which instrument, by number. It’s stored as one less than most lists of instruments number it.' });
                    return said(`${a}`);
                }
                r.u8('Instrument', 'Program number', {
                    show: (v) => GENERAL_MIDI[v] ?? n(v),
                    note: 'Which instrument, by its number in General MIDI. It’s stored as one less than that list numbers it.',
                });
                return said(GENERAL_MIDI[a] ?? `${a}`);
            case 0xe: {
                const bend = (r.u8At(r.at) & 0x7f) + (r.u8At(r.at + 1) & 0x7f) * 128 - 8192;
                r.u8('Low part', 'LSB', { note: 'The low 7 bits of how far to bend.' });
                r.u8('High part', 'MSB', { note: 'The high 7 bits. Together, 8,192 is no bend.' });
                return said(bend ? `${bend > 0 ? '+' : ''}${n(bend)}` : 'None');
            }
            case 0xa:
                r.u8('Note', 'Key number', { show: noteName, note: 'Which note, counted in semitones. 60 is middle C.' });
                r.u8('Pressure', 'Pressure value', { show: (v) => `${v} of 127`, note: 'How hard the key is pressed.' });
                return said(`${noteName(a)}, ${b}`);
            default:
                r.u8('Pressure', 'Pressure value', { show: (v) => `${v} of 127`, note: 'How hard the keys are pressed.' });
                return said(`${a}`);
        }
    }
    if (status === 0xf0 || status === 0xf7) {
        r.u8('Event', 'Status byte', { hex: true, note: 'A message for one make of synthesizer.' });
        const size = variableLength(r, end, 'Size', (v) => plural(v, 'byte'), 'How long the message is.');
        if (size === null || r.at + size > end) return null;
        r.bytes('Message', 'Data', size, 'What the synthesizer is told, in its maker’s own format.');
        return {
            name: 'Message to the synthesizer',
            value: plural(size, 'byte'),
            note: 'Something only one make of synthesizer understands, such as the setup of its sounds.',
            term: 'System Exclusive',
        };
    }
    if (status !== 0xff || r.at + 2 > end) return null;
    const type = r.u8At(r.at + 1);
    const [name, term, note] = META[type] ?? [`Unknown (${h(type, 2)})`, 'Meta-Event', 'Not one the MIDI specification has.'];
    r.u8('Event', 'Status byte', { hex: true, note: 'Something about the music, which isn’t sent to the synthesizer.' });
    r.u8('Kind', 'Type', { show: () => name, note: 'What it says.' });
    const size = variableLength(r, end, 'Size', (v) => plural(v, 'byte'), 'How long what it says is.');
    if (size === null || r.at + size > end) return null;
    const at = r.at;
    const body = r.data.subarray(at, at + size);
    let value = size ? plural(size, 'byte') : '';
    if (type === 0x51 && size === 3) {
        const micro = (body[0] << 16) | (body[1] << 8) | body[2];
        value = micro ? `${n(Math.round(6e8 / micro) / 10)} beats per minute` : 'No time at all';
        r.big('Beat', 'tttttt', 3, {
            show: (v) => `${n(v)} millionths of a second`,
            note: xmidi ? 'How long each beat lasts. XMIDI’s player ignores it, as its times are already in ticks of its own.' : 'How long each beat lasts.',
        });
    } else if (type === 0x58 && size === 4) {
        value = `${body[0]}/${2 ** Math.min(body[1], 16)}`;
        r.u8('Beats per bar', 'nn', { note: 'The top number of the time signature.' });
        r.u8('Note for a beat', 'dd', { show: (v) => `1/${2 ** Math.min(v, 16)}`, note: 'The bottom number, stored as a power of two.' });
        r.u8('Metronome', 'cc', { note: 'How many of MIDI’s clocks pass between the metronome’s clicks. There are 24 to a quarter note.' });
        r.u8('32nd notes per quarter note', 'bb', { note: 'Almost always 8.' });
    } else if (type === 0x54 && size === 5) {
        value = [...body.subarray(0, 4)].map((v, i) => String(i ? v : v & 0x1f).padStart(2, '0')).join(':');
        r.bits(
            'Hour',
            'hr',
            1,
            [
                [0, 5, 'Hour', 'hr', 'The hour.'],
                [5, 2, 'Frames per second', 'type', 'How the film’s frames are counted.', { 0: '24', 1: '25', 2: '29.97 (30, dropping some)', 3: '30' }],
            ],
            'The hour, and in the top bits how many frames a second of film has.',
            (v) => `${v & 0x1f}`
        );
        r.u8('Minute', 'mn', { note: 'The minute.' });
        r.u8('Second', 'se', { note: 'The second.' });
        r.u8('Frame', 'fr', { note: 'The frame of film within that second.' });
        r.u8('Part of a frame', 'ff', { note: 'In hundredths of a frame.' });
    } else if (type === 0x59 && size === 2) {
        const sharps = (body[0] << 24) >> 24;
        value = `${sharps === 0 ? 'No sharps or flats' : plural(Math.abs(sharps), sharps > 0 ? 'sharp' : 'flat')}, ${body[1] ? 'minor' : 'major'}`;
        r.u8('Sharps or flats', 'sf', { show: () => `${sharps}`, note: 'Above 0 is sharps, and below 0 flats.' });
        r.pick('Mode', 'mi', 1, { 0: 'Major', 1: 'Minor' }, 'Whether the key is major or minor.');
    } else if (type >= 1 && type <= 0xf && size) {
        const text = textOf(body);
        value = quoted(glimpse(text));
        r.push({ name: 'Text', offset: at + r.shift, length: size, value: glimpse(text, 200), note: 'What it says.', term: 'text' });
        r.at += size;
    } else r.bytes('Value', 'data', size, 'What it says.');
    return { name, value, note, term, last: type === 0x2f };
}

/** An event with the fields that `inside` reads, or null when it can't be read. */
export function eventField(r: FieldReader, from: number, said: EventSaid): Field {
    return {
        name: said.name,
        offset: from + r.shift,
        length: r.at - from,
        value: said.value || undefined,
        note: said.note,
        term: said.term,
        ...(said.leftOut ? { facts: [['Status byte', 'Left out: it’s the last event’s again (“running status”)']] } : {}),
        ...(r.fields.length ? { children: r.fields } : {}),
    };
}
