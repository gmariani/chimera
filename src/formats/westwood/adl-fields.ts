import { field } from '../../core/bytes';
import { FieldReader, h, n, plural, type BitPart } from '../../core/field-reader';
import type { Field } from '../../core/types';

/**
 * What each command of Westwood's AdLib music is for, value by value, and what
 * an instrument's bytes tell the chip. The commands' terms are the names of
 * ScummVM's functions for them, and what their values do is as those functions
 * use them (engines/kyra/sound/drivers/adlib.cpp, facts only). The instrument's
 * terms are Yamaha's names for the chip's registers (the YM3812's manual).
 */

/** One value of a command. */
interface Part {
    name: string;
    note: string;
    /** 1 byte unless said: `be` and `le` are 2, high or low byte first. */
    as?: 'be' | 'le' | 'signed' | 'drums' | 'note' | 'place';
    show?: (v: number) => string | number;
}
interface Kind {
    term: string;
    note: string;
    parts?: Part[];
}

const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const ticks = (v: number) => plural(v, 'tick');
const register = (v: number) => h(v, 2);
const voice = (v: number) => (v === 9 ? 'The conductor' : v > 9 ? `${v}, which there isn’t` : `Voice ${v}`);
const more = (v: number) => (v > 0 ? `+${v}` : `${v}`);
const DRUM_BITS: BitPart[] = [
    [0, 1, 'Hi-hat', 'HH', 'The hi-hat, one of the chip’s five drums.'],
    [1, 1, 'Cymbal', 'TC', 'The cymbal, one of the chip’s five drums.'],
    [2, 1, 'Tom-tom', 'TOM', 'The tom-tom, one of the chip’s five drums.'],
    [3, 1, 'Snare drum', 'SD', 'The snare drum, one of the chip’s five drums.'],
    [4, 1, 'Bass drum', 'BD', 'The bass drum, one of the chip’s five drums.'],
];
const LENGTH = (what: string): Part => ({ name: 'Length', note: `How long ${what}. The voice’s tempo sets how fast its ticks go.`, show: ticks });
const VOICE: Part = { name: 'Voice', note: 'Which voice it’s for.', show: voice };
const PLACE = (what: string): Part => ({ name: 'Place', note: `${what}. It’s stored as how many bytes to move.`, as: 'place' });
const QUIETER = 'Added to how much the voice is quietened: 0 changes nothing, and more is quieter.';
const DRUM_LEVEL: Part[] = [
    { name: 'Drums', note: 'Which drums it’s for.', as: 'drums' },
    { name: 'Level', note: 'How much quieter to make them.' },
];
const gap: Kind = { term: 'update_stopChannel', note: 'The player has no command with this number, and stops the voice.' };
const nothing: Kind = { term: 'update_nop', note: 'Does nothing.' };

/** Each command, by its number (the byte less 0x80). Any that isn't here is a gap in the player's table. */
const KINDS: Record<number, Kind> = {
    0: {
        term: 'update_setRepeat',
        note: 'Starts a loop, which the repeat command below it closes.',
        parts: [{ name: 'Times', note: 'How many times what follows plays.', show: (v) => plural(v || 256, 'time') }],
    },
    1: { term: 'update_checkRepeat', note: 'Counts one time round the loop, and goes back while any are left.', parts: [PLACE('Where the loop starts again')] },
    2: {
        term: 'update_setupProgram',
        note: 'Starts another program, which plays at the same time on its own voice.',
        parts: [{ name: 'Program', note: 'Which program to start, by its number in the table.', show: (v) => (v === 0xff ? 'None' : `Program ${v}`) }],
    },
    3: { term: 'update_setNoteSpacing', note: 'Sets the silence between notes.', parts: [{ name: 'Silence', note: 'How long before a note’s end it goes quiet.', show: ticks }] },
    4: { term: 'update_jump', note: 'Goes on from somewhere else. Music that loops forever ends with one of these.', parts: [PLACE('Where to go on from')] },
    5: { term: 'update_jumpToSubroutine', note: 'Plays commands from somewhere else, then comes back here.', parts: [PLACE('Where those commands are')] },
    6: { term: 'update_returnFromSubroutine', note: 'Goes back to just after the call that led here.' },
    7: {
        term: 'update_setBaseOctave',
        note: 'Moves the notes that follow up or down by whole octaves.',
        parts: [{ name: 'Octaves', note: 'How much to add to each note’s octave. It’s added to the note’s byte, whose high half is the octave.', show: register }],
    },
    8: { term: 'update_stopChannel', note: 'Ends the program, and frees its voice.' },
    9: { term: 'update_playRest', note: 'Silence.', parts: [LENGTH('the silence lasts')] },
    10: {
        term: 'update_writeAdLib',
        note: 'Sets one of the chip’s registers directly.',
        parts: [
            { name: 'Register', note: 'Which register to set.', show: register },
            { name: 'Value', note: 'What to set it to.', show: register },
        ],
    },
    11: {
        term: 'update_setupNoteAndDuration',
        note: 'Moves the voice to another note without striking it again.',
        parts: [{ name: 'Note', note: 'The note: its octave, and which of the twelve in it.', as: 'note' }, LENGTH('until the next command')],
    },
    12: { term: 'update_setBaseNote', note: 'Moves the notes that follow up or down by semitones.', parts: [{ name: 'Semitones', note: 'How much to add to each note.', as: 'signed', show: more }] },
    13: {
        term: 'update_setupSecondaryEffect1',
        note: 'Keeps changing one of the voice’s registers, from a list of values, as it plays.',
        parts: [
            { name: 'Speed', note: 'How often to take the next value: more is faster.' },
            { name: 'Last value', note: 'Which value the list starts from. It’s read backwards, round and round.' },
            { name: 'Register', note: 'Which of the chip’s registers to change.', show: register },
            { name: 'List', note: 'Where the list of values is.', as: 'le', show: (v) => h(v, 4) },
        ],
    },
    14: { term: 'update_stopOtherChannel', note: 'Ends whatever another voice is playing.', parts: [VOICE] },
    15: {
        term: 'update_waitForEndOfProgram',
        note: 'Waits here until another program has ended.',
        parts: [{ name: 'Program', note: 'Which program to wait for. It’s the voice that program plays on that’s watched.', show: (v) => `Program ${v}` }],
    },
    16: {
        term: 'update_setupInstrument',
        note: 'Sets the voice up to sound like one of the instruments.',
        parts: [{ name: 'Instrument', note: 'Which one, by its number in the table.', show: (v) => `Instrument ${v}` }],
    },
    17: {
        term: 'update_setupPrimaryEffectSlide',
        note: 'Makes the pitch slide steadily up or down.',
        parts: [
            { name: 'Speed', note: 'How often the pitch moves: more is faster.' },
            { name: 'Step', note: 'How far it moves each time. Below 0 slides down.', as: 'be', show: (v) => more((v << 16) >> 16) },
        ],
    },
    18: { term: 'update_removePrimaryEffectSlide', note: 'Holds the pitch still again.' },
    19: { term: 'update_setBaseFreq', note: 'Tunes the notes that follow slightly sharp.', parts: [{ name: 'Added', note: 'How much to add to each note’s frequency, as the chip counts it.' }] },
    21: {
        term: 'update_setupPrimaryEffectVibrato',
        note: 'Makes the pitch waver.',
        parts: [
            { name: 'Speed', note: 'How often the pitch moves: more is faster.' },
            { name: 'Depth', note: 'How far it moves each time: more is further, up to 9.' },
            { name: 'Steps', note: 'How many moves up from the note it goes before it turns back.' },
            { name: 'Delay', note: 'How long a note holds steady before it starts to waver.', show: (v) => plural(v, 'step') },
        ],
    },
    26: {
        term: 'update_setPriority',
        note: 'Sets how hard it is for another program to take this voice.',
        parts: [{ name: 'Priority', note: 'Only a program of the same or higher priority can take the voice.' }],
    },
    28: {
        term: 'update_setBeat',
        note: 'Starts the beat that voices can wait for, to stay together.',
        parts: [{ name: 'Length', note: 'How long each beat is. The player halves this and counts that many of the music’s ticks.' }],
    },
    29: {
        term: 'update_waitForNextBeat',
        note: 'Waits here for the beat.',
        parts: [{ name: 'Beats', note: 'Which bit of the beat count to wait for: 1 is every second beat, 2 every fourth, and so on.', show: register }],
    },
    30: { term: 'update_setExtraLevel1', note: 'Sets the first of three amounts the voice is quietened by.', parts: [{ name: 'Level', note: QUIETER }] },
    32: { term: 'update_setupDuration', note: 'Lets the note go on sounding for longer.', parts: [LENGTH('until the next command')] },
    33: { term: 'update_playNote', note: 'Strikes the last note again.', parts: [LENGTH('the note lasts')] },
    36: {
        term: 'update_setFractionalNoteSpacing',
        note: 'Makes the silence after each note a share of its length.',
        parts: [{ name: 'Eighths', note: 'How many eighths of the note are silent. Only 0 to 7 count.' }],
    },
    38: { term: 'update_setTempo', note: 'Sets the music’s own tempo, which the beat follows.', parts: [{ name: 'Tempo', note: 'How many of every 256 of the player’s steps count as a tick.' }] },
    39: { term: 'update_removeSecondaryEffect1', note: 'Stops changing the register.' },
    41: { term: 'update_setChannelTempo', note: 'Sets this voice’s own tempo.', parts: [{ name: 'Tempo', note: 'How many of every 256 of the player’s steps count as a tick.' }] },
    43: { term: 'update_setExtraLevel3', note: 'Sets the third of three amounts the voice is quietened by.', parts: [{ name: 'Level', note: QUIETER }] },
    44: { term: 'update_setExtraLevel2', note: 'Sets the second of three amounts a voice is quietened by.', parts: [VOICE, { name: 'Level', note: QUIETER }] },
    45: {
        term: 'update_changeExtraLevel2',
        note: 'Makes a voice quieter or louder, by changing its second level.',
        parts: [VOICE, { name: 'Change', note: 'What to add to the level. Above 0 is quieter.', as: 'signed', show: more }],
    },
    46: {
        term: 'update_setAMDepth',
        note: 'Sets how strong the chip’s tremolo is, for every voice.',
        parts: [{ name: 'Depth', note: 'Deep wavers by 4.8 dB, and shallow by 1.', show: (v) => (v & 1 ? 'Deep' : 'Shallow') }],
    },
    47: {
        term: 'update_setVibratoDepth',
        note: 'Sets how strong the chip’s vibrato is, for every voice.',
        parts: [{ name: 'Depth', note: 'Deep wavers by 14 hundredths of a semitone, and shallow by 7.', show: (v) => (v & 1 ? 'Deep' : 'Shallow') }],
    },
    48: {
        term: 'update_changeExtraLevel1',
        note: 'Makes the voice quieter or louder, by changing its first level.',
        parts: [{ name: 'Change', note: 'What to add to the level. Above 0 is quieter.', as: 'signed', show: more }],
    },
    51: { term: 'update_clearChannel', note: 'Ends whatever another voice is playing, and silences it at once.', parts: [VOICE] },
    53: {
        term: 'update_changeNoteRandomly',
        note: 'Shifts the pitch by a random amount.',
        parts: [{ name: 'Most', note: 'Which bits of a random number are added to the pitch.', as: 'be', show: (v) => h(v, 4) }],
    },
    54: { term: 'update_removePrimaryEffectVibrato', note: 'Holds the pitch still again.' },
    57: {
        term: 'update_pitchBend',
        note: 'Bends the note up or down, by almost a tone at most.',
        parts: [{ name: 'Bend', note: 'How far, from -31 to 31. Below 0 bends down.', as: 'signed', show: more }],
    },
    58: { term: 'update_resetToGlobalTempo', note: 'Sets this voice’s tempo to the music’s.' },
    59: nothing,
    60: {
        term: 'update_setDurationRandomness',
        note: 'Makes the lengths that follow vary at random.',
        parts: [{ name: 'Most', note: 'Which bits of a random number are added to each length.', show: register }],
    },
    61: { term: 'update_changeChannelTempo', note: 'Makes this voice faster or slower.', parts: [{ name: 'Change', note: 'What to add to its tempo. Below 0 is slower.', as: 'signed', show: more }] },
    63: {
        term: 'updateCallback46',
        note: 'Picks two of the player’s built-in tables. What for isn’t known.',
        parts: [
            { name: 'Unknown', note: 'When it’s 2, the first voice’s pitch is set from the table.' },
            { name: 'Table', note: 'Which of the tables to use.' },
        ],
    },
    64: nothing,
    65: {
        term: 'update_setupRhythmSection',
        note: 'Turns the chip’s last three voices into five drums.',
        parts: [
            { name: 'Bass drum', note: 'The instrument for the bass drum, by number.', show: (v) => `Instrument ${v}` },
            { name: 'Hi-hat and snare drum', note: 'The instrument for these two, by number.', show: (v) => `Instrument ${v}` },
            { name: 'Tom-tom and cymbal', note: 'The instrument for these two, by number.', show: (v) => `Instrument ${v}` },
            { name: 'Bass drum octave', note: 'The octave, and the top 2 bits of the pitch, as the chip’s register has them.', show: register },
            { name: 'Bass drum pitch', note: 'The low 8 bits of its pitch.', show: register },
            { name: 'Hi-hat and snare drum octave', note: 'The octave, and the top 2 bits of the pitch, as the chip’s register has them.', show: register },
            { name: 'Hi-hat and snare drum pitch', note: 'The low 8 bits of their pitch.', show: register },
            { name: 'Tom-tom and cymbal octave', note: 'The octave, and the top 2 bits of the pitch, as the chip’s register has them.', show: register },
            { name: 'Tom-tom and cymbal pitch', note: 'The low 8 bits of their pitch.', show: register },
        ],
    },
    66: { term: 'update_playRhythmSection', note: 'Strikes some of the drums.', parts: [{ name: 'Drums', note: 'Which drums to strike.', as: 'drums' }] },
    67: { term: 'update_removeRhythmSection', note: 'Turns the drums back into three ordinary voices.' },
    68: { term: 'update_setRhythmLevel2', note: 'Sets the second of two amounts the drums are quietened by.', parts: DRUM_LEVEL },
    69: {
        term: 'update_changeRhythmLevel1',
        note: 'Makes some drums quieter or louder, by changing their first level.',
        parts: [DRUM_LEVEL[0], { name: 'Change', note: 'What to add to the level. Above 0 is quieter.', as: 'signed', show: more }],
    },
    70: { term: 'update_setRhythmLevel1', note: 'Sets the first of two amounts the drums are quietened by.', parts: DRUM_LEVEL },
    71: { term: 'update_setSoundTrigger', note: 'Leaves a number for the game to read, so it can act in time with the music.', parts: [{ name: 'Signal', note: 'The number the game sees.' }] },
    72: {
        term: 'update_setTempoReset',
        note: 'Sets whether the voice keeps to the music’s tempo.',
        parts: [{ name: 'Keep to it', note: 'Whether the voice takes the music’s tempo again at every step, whatever its own was set to.', show: (v) => (v ? 'Yes' : 'No') }],
    },
    73: {
        term: 'updateCallback56',
        note: 'Sets two values ScummVM’s player keeps but never uses.',
        parts: [
            { name: 'Unknown', note: 'What it’s for isn’t known.' },
            { name: 'Unknown', note: 'What it’s for isn’t known.' },
        ],
    },
};

/** A note's byte: "E, octave 4". Westwood's notes are 0 to 11; past them runs into the next octave. */
export const noteName = (v: number) => `${NOTES[(v & 15) % 12]}, octave ${(v >> 4) + ((v & 15) >= 12 ? 1 : 0)}`;
const NOTE_BITS: BitPart[] = [
    [4, 4, 'Octave', 'rawNote', 'Which octave, before what the voice adds to it.'],
    [0, 4, 'Note', 'rawNote', 'Which of the octave’s twelve notes, in semitones up from C, before what the voice adds to it.', (v) => `${v} (${NOTES[v % 12]})`],
];

/** One command, its values each a field: `to` is where a jump, repeat or call goes, `value` what it says in place of its values, `aside` what else there is to say. */
export function commandField(data: Uint8Array, at: number, length: number, name: string, { to, value, aside }: { to?: number; value?: string; aside?: string } = {}): Field {
    const op = data[at];
    const r = new FieldReader(data, at);
    if (op < 0x80) {
        r.bits('Note', 'rawNote', 1, NOTE_BITS, 'Below 0x80, so it’s a note and not a command.', noteName);
        r.u8('Length', 'duration', { show: ticks, note: 'How long the note lasts. The voice’s tempo sets how fast its ticks go.' });
        return { ...field(name, at, length, `${noteName(op)}, for ${ticks(data[at + 1])}`, aside ?? 'Strikes a note.'), children: r.fields };
    }
    const kind = KINDS[op & 0x7f] ?? gap;
    r.u8('Command', undefined, { show: (v) => `${v & 0x7f} (${h(v, 2)})`, note: 'From 0x80 up, so it’s a command and not a note. The rest of the byte is the command’s number.' });
    for (const p of kind.parts ?? []) {
        if (r.at >= at + length) break;
        if (p.as === 'drums') r.bits(p.name, undefined, 1, DRUM_BITS, p.note);
        else if (p.as === 'note') r.bits(p.name, 'rawNote', 1, NOTE_BITS, p.note, noteName);
        else if (p.as === 'be') r.big(p.name, undefined, 2, { show: p.show, note: p.note });
        else if (p.as === 'le') r.u16(p.name, undefined, { show: p.show, note: p.note });
        else if (p.as === 'place') r.i16(p.name, undefined, { show: (v) => (to === undefined ? n(v) : `Byte ${n(to)}`), note: p.note });
        else if (p.as === 'signed') {
            const v = (data[r.at] << 24) >> 24;
            r.u8(p.name, undefined, { show: () => p.show?.(v) ?? v, note: p.note });
        } else r.u8(p.name, undefined, { show: p.show, note: p.note });
    }
    const says = r.fields.slice(1).map((f) => f.value);
    return { ...field(name, at, length, value ?? (says.length ? says.join(', ') : undefined), aside ? `${kind.note} ${aside}` : kind.note, kind.term, h(op, 2)), children: r.fields };
}

const WAVES: Record<number, string> = {
    0: 'Sine',
    1: 'Half a sine: only the top half of each wave',
    2: 'A sine folded up, so both halves are above',
    3: 'Quarters of a sine, each cut off at its top',
};
/** The chip's multiples: 11, 13 and 14 are 10, 12 and 15. */
const multiple = (v: number) => (v === 0 ? '× ½' : `× ${v === 11 ? 10 : v === 13 ? 12 : v === 14 ? 15 : v}`);
const SCALING: Record<number, string> = { 0: 'The same', 1: '3 dB quieter for each octave up', 2: '1.5 dB quieter for each octave up', 3: '6 dB quieter for each octave up' };

/** An instrument's 11 bytes: what the player writes to the chip's registers for the voice's two operators. */
export function instrumentFields(data: Uint8Array, at: number): Field[] {
    const r = new FieldReader(data, at);
    /** The same register for each operator. */
    const both = (read: (who: string, which: number) => void) => {
        read('Modulator', 0);
        read('Carrier', 3);
    };
    both((who, k) =>
        r.bits(
            `${who} character`,
            `0x${(0x20 + k).toString(16)}`,
            1,
            [
                [0, 4, 'Multiple', 'MULTI', 'How its pitch compares to the note’s.', multiple],
                [4, 1, 'Shorter when higher', 'KSR', 'High notes rise and fade faster than low ones.'],
                [5, 1, 'Held', 'EG-TYP', 'The sound holds while the note lasts. Without this it fades away by itself.'],
                [6, 1, 'Vibrato', 'VIB', 'Its pitch wavers.'],
                [7, 1, 'Tremolo', 'AM', 'Its volume wavers.'],
            ],
            who === 'Modulator' ? 'What the first of the voice’s two operators, or wave makers, is like.' : 'What the second of the voice’s two operators is like.'
        )
    );
    r.bits(
        'Feedback and connection',
        '0xC0',
        1,
        [
            [0, 1, 'Joined by', 'C', 'Whether the modulator’s wave shapes the carrier’s, or the two are heard side by side.', { 0: 'The modulator shapes the carrier', 1: 'Both are heard' }],
            [1, 3, 'Feedback', 'FB', 'How much the modulator’s own wave shapes itself, which makes it harsher.', (v) => `${v} of 7`],
        ],
        'How the two operators work together.',
        (v) => `${v & 1 ? 'Both heard' : 'The modulator shapes the carrier'}, feedback ${(v >> 1) & 7}`
    );
    both((who, k) =>
        r.bits(`${who} waveform`, `0x${(0xe0 + k).toString(16).toUpperCase()}`, 1, [[0, 2, 'Shape', 'WS', 'The shape of its wave.', WAVES]], 'What shape of wave it makes.', (v) => WAVES[v & 3])
    );
    both((who, k) =>
        r.bits(
            `${who} level`,
            `0x${(0x40 + k).toString(16)}`,
            1,
            [
                [0, 6, 'Quietened by', 'TL', 'In steps of 0.75 dB. The player adds the voice’s levels to this.', (v) => `${n(v * 0.75)} dB`],
                [6, 2, 'Higher notes', 'KSL', 'How much quieter high notes are.', SCALING],
            ],
            who === 'Modulator' ? 'How strong the modulator’s wave is: how much it shapes the carrier, or how loud it is.' : 'How loud the carrier is, which is how loud the voice is.',
            (v) => `${n((v & 63) * 0.75)} dB quieter`
        )
    );
    both((who, k) =>
        r.bits(
            `${who} attack and decay`,
            `0x${(0x60 + k).toString(16)}`,
            1,
            [
                [0, 4, 'Decay', 'DR', 'How fast it then falls to its sustain level: more is faster, 0 is never.', (v) => `${v} of 15`],
                [4, 4, 'Attack', 'AR', 'How fast it rises to full when a note starts: more is faster, 0 is never.', (v) => `${v} of 15`],
            ],
            'How it starts when a note is struck.',
            (v) => `Attack ${v >> 4}, decay ${v & 15}`
        )
    );
    both((who, k) =>
        r.bits(
            `${who} sustain and release`,
            `0x${(0x80 + k).toString(16)}`,
            1,
            [
                [0, 4, 'Release', 'RR', 'How fast it fades once the note is let go: more is faster.', (v) => `${v} of 15`],
                [4, 4, 'Sustain', 'SL', 'How much quieter than full it is once the decay is over.', (v) => `${v === 15 ? 93 : v * 3} dB quieter`],
            ],
            'How it holds, and how it ends.',
            (v) => `Sustain ${v >> 4}, release ${v & 15}`
        )
    );
    return r.fields;
}
