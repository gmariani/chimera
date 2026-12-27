import { bytesLabel, field, hex } from '../../core/bytes';
import { FieldReader, bitsOf, glimpse, h, n, plural, quoted, textOf } from '../../core/field-reader';
import type { BitPart } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { ilog, PackedBits } from './bits';
import { theoraSetup } from './theora-setup';
import { vorbisSetup } from './vorbis-setup';

/**
 * What the packets of an Ogg stream hold, by codec: Vorbis, Opus, FLAC, Speex and Theora. Each stream starts with header
 * packets that say how to play it, and the rest are sound or pictures. Fields are placed as in the packet, from 0; the Ogg
 * reader puts them where the packet is in the file, which may be in several pieces.
 *
 * Sources, and the names of the fields: the Vorbis I specification (https://xiph.org/vorbis/doc/Vorbis_I_spec.html), Opus's
 * RFC 7845 for the headers and RFC 6716 for the packets' first byte, FLAC's RFC 9639, which has its Ogg mapping, Speex's
 * SpeexHeader (speex_header.h, https://github.com/xiph/speex) and the Theora specification (https://www.theora.org/doc/Theora.pdf).
 */

/** What a packet is, and its parts. */
export interface PacketSaid {
    name: string;
    term?: string;
    value: string;
    note: string;
    parts: Field[];
}

export interface Codec {
    name: string;
    kind: 'sound' | 'video' | 'other';
    /** What the granule position counts per second: samples, or Theora's frames. */
    rate: number;
    channels: number;
    /** Bits per sample, for the codecs that keep it. */
    bits: number;
    /** Samples at the start of the stream that aren't played. */
    skip: number;
    /** Theora: how many of the granule position's low bits count the frames since a key frame. */
    shift: number;
    /** Theora: the picture's size. */
    size: string;
    tags: [string, string][];
    /** The header packets, in order. */
    heads: PacketSaid[];
    /** Any other packet, from the bytes at its start. */
    data: (start: Uint8Array) => PacketSaid;
    /** Vorbis: how many samples a packet's block has, 0 when it isn't known. */
    block?: (start: Uint8Array) => number;
}

type Warn = (message: string) => void;

const utf8 = new TextDecoder();
/** Longest tag value shown. */
const MAX_VALUE = 200;
/** Tags broken out, at most, and points in a seek table. */
const MAX_LISTED = 1000;
export const cut = (text: string) => (text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE)}…` : text);
export const isPicture = (key: string) => /^(METADATA_BLOCK_PICTURE|COVERART)$/i.test(key);
const u32be = (bytes: Uint8Array, at: number) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
const starts = (bytes: Uint8Array, text: string, at = 0) => textOf(bytes.subarray(at, at + text.length)) === text;
const hz = (v: number) => `${n(v)} Hz`;
const bitRate = (v: number) => (v > 0 ? `${n(Math.round(v / 1000))} kbit/s` : 'Not given');

/** Packets whose parts aren't on whole bytes, or aren't known. */
const plain = (name: string, note: string) => (): PacketSaid => ({ name, value: '', note, parts: [] });

/** The rest of a packet, as one field. */
const rest = (r: FieldReader, name: string, note: string, term?: string) => r.bytes(name, term, r.data.length - r.at, note);

/** A big-endian number whose bits are several values; bit 0 is its lowest. */
function bigBits(r: FieldReader, name: string, term: string | undefined, size: 2, parts: BitPart[], note: string, says: (v: number) => string): number {
    const at = r.at;
    const v = (r.u8At(at) << 8) | r.u8At(at + 1);
    const children = parts.map(([shift, width, plainName, partTerm, about, words]) => {
        const x = bitsOf(v, shift, width);
        return field(plainName, at, size, typeof words === 'function' ? words(x) : words ? (words[x] ?? `Unknown (${n(x)})`) : n(x), about, partTerm, x);
    });
    r.push({ ...field(name, at, size, says(v), note, term, h(v, size * 2)), children });
    r.at += size;
    return v;
}

/** The names the Vorbis comment standard proposes for tags. */
const TAG_NAMES: Record<string, [name: string, note: string]> = {
    TITLE: ['Title', 'The name of the track or work.'],
    VERSION: ['Version', 'Which version of the track it is, such as a remix.'],
    ALBUM: ['Album', 'The collection the track belongs to.'],
    TRACKNUMBER: ['Track number', 'Where the track is in its collection.'],
    ARTIST: ['Artist', 'Who made the work: the band, the singer or the composer.'],
    PERFORMER: ['Performer', 'Who performs it, when that isn’t the artist.'],
    COPYRIGHT: ['Copyright', 'Who holds the rights, and since when.'],
    LICENSE: ['License', 'What others may do with it.'],
    ORGANIZATION: ['Organization', 'Who released it, such as a record label.'],
    DESCRIPTION: ['Description', 'What it holds, in a few words.'],
    GENRE: ['Genre', 'What kind of music or sound it is.'],
    DATE: ['Date', 'When it was recorded.'],
    LOCATION: ['Location', 'Where it was recorded.'],
    CONTACT: ['Contact', 'How to reach who made or released it.'],
    ENCODER: ['Packed with', 'The program that packed the sound or video. It isn’t in the standard’s list, but most programs write it.'],
    ISRC: ['Recording code (ISRC)', 'The international number of this recording.'],
};

/** A block of Vorbis comments, which all five codecs keep their tags in: who wrote the file, then "KEY=value" texts. */
function comments(r: FieldReader, warn: Warn): [string, string][] {
    const end = r.data.length;
    const tags: [string, string][] = [];
    const tooLong = () => warn('The tags run past the end of their packet.');
    const text = (name: string, term: string, size: number, note: string) => {
        const said = utf8.decode(r.data.subarray(r.at, r.at + size));
        if (size) r.push(field(name, r.at, size, glimpse(said, MAX_VALUE) || '(blank)', note, term));
        r.at += size;
        return said;
    };

    if (r.at + 4 + r.u32At(r.at) > end) {
        tooLong();
        rest(r, 'Broken tags', 'Their first length is more than there is, so they can’t be read.');
        return tags;
    }
    text('Written by', 'vendor_string', r.u32('Length', 'vendor_length', { note: 'How many bytes of text follow.', show: bytesLabel }), 'The software that made the stream.');
    if (r.at + 4 > end) {
        tooLong();
        if (r.at < end) rest(r, 'Broken tags', 'Too short for the number of tags.');
        return tags;
    }
    const count = r.u32('Tags', 'user_comment_list_length', { note: 'How many tags follow.' });
    for (let i = 0; i < count; i++) {
        if (r.at + 4 > end || r.at + 4 + r.u32At(r.at) > end) {
            tooLong();
            break;
        }
        const size = r.u32At(r.at);
        const said = utf8.decode(r.data.subarray(r.at + 4, r.at + 4 + size));
        const equals = said.indexOf('=');
        const key = equals < 0 ? said : said.slice(0, equals);
        const value = equals < 0 ? '' : said.slice(equals + 1);
        tags.push([key, value]);
        if (i >= MAX_LISTED) {
            const from = r.at;
            r.at += 4 + size;
            const last = r.fields.at(-1)!;
            if (i > MAX_LISTED) last.length = r.at - last.offset;
            else r.push(field('More tags', from, 4 + size, plural(count - MAX_LISTED, 'tag'), 'More of the same: there are too many to show one by one.'));
            continue;
        }
        const known = TAG_NAMES[key.toUpperCase()];
        const picture = isPicture(key);
        r.group(
            known?.[0] ?? (picture ? 'Picture' : glimpse(key) || 'A tag with no name'),
            known || picture ? glimpse(key) : undefined,
            () => {
                r.u32('Length', 'length', { note: 'How many bytes of text follow.', show: bytesLabel });
                text('Text', 'user_comments', size, 'The tag’s name, an equals sign and its value, in UTF-8.');
                return picture ? `${bytesLabel(value.length)} of Base64` : cut(value) || '(blank)';
            },
            known?.[1] ?? (picture ? 'A picture, such as the album’s cover, written as text.' : 'A tag of the maker’s own: any name is allowed.')
        );
    }
    return tags;
}

const TAGS_NOTE = 'What the file is about, for people: its title, who made it, and so on.';
const tagsSaid = (tags: [string, string][]) => plural(tags.length, 'tag');

/** The kinds of packet Vorbis and Theora start with, which is a number and the codec's name. */
function headStart(r: FieldReader, codec: 'vorbis' | 'theora', words: Record<number, string>): void {
    if (codec === 'vorbis') r.pick('Packet type', 'packet_type', 1, words, 'Which of the three header packets this is.');
    else r.u8('Packet type', 'HEADERTYPE', { note: 'Which of the three header packets this is.', show: (v) => words[v] ?? 'Unknown' });
    r.fixed('Codec', undefined, 6, 'Every header packet names its codec.');
}

/** The bits a Vorbis packet starts with: its mode, and for a long block what its neighbors are (section 4.3.1). */
function vorbisStart(b: PackedBits, modes: boolean[], sizes: [short: number, long: number]): number {
    if (!modes.length || b.left < 1 + ilog(modes.length - 1)) return 0;
    if (b.number('Packet type', 'packet_type', 1, 'Always 0, for sound.', (v) => (v ? 'Not sound' : 'Sound'))) return 0;
    // With one mode there's nothing to say, so it takes no bits.
    const mode =
        modes.length > 1
            ? b.number('Mode', 'mode_number', ilog(modes.length - 1), 'Which entry in the setup header’s list of modes the block uses. Each file has its own list.', (v) =>
                  v < modes.length ? `${v} (${modes[v] ? 'long' : 'short'} blocks)` : `${v} (not in the list)`
              )
            : 0;
    if (mode >= modes.length) return 0;
    const size = sizes[modes[mode] ? 1 : 0];
    if (modes[mode] && b.left >= 2) {
        const words = (v: number) => (v ? 'Long' : 'Short');
        b.number('Block before', 'previous_window_flag', 1, 'A long block fades in faster after a short one.', words);
        b.number('Block after', 'next_window_flag', 1, 'It fades out faster before a short one.', words);
    }
    return size;
}

function vorbisPacket(start: Uint8Array, modes: boolean[], sizes: [short: number, long: number]): PacketSaid {
    const said: PacketSaid = { name: 'Sound', value: '', note: 'One block of packed sound: its loudness over the range of pitches, then the detail. Half of it overlaps the block before.', parts: [] };
    const b = new PackedBits(start, 0, true);
    const size = vorbisStart(b, modes, sizes);
    if (!size) return start.length ? said : { ...said, value: 'Empty' };
    const value = `${size === sizes[1] ? 'Long' : 'Short'} block of ${n(size)} samples`;
    const r = new FieldReader(start, (b.at + 7) >> 3);
    r.push({ ...field('Block start', 0, r.at, value, 'What kind of block it is. The sound starts at the next bit, in the same byte.'), children: b.fields });
    rest(r, 'Packed sound', 'For each channel its curve of loudness, then the detail, in the setup header’s codes.');
    return { ...said, value, parts: r.fields };
}

function vorbis(packets: Uint8Array[], warn: Warn, detail: boolean): Codec {
    const types = { 1: 'Identification', 3: 'Comments', 5: 'Setup' };
    const [first, second, third] = packets;
    const r = new FieldReader(first, 0);
    headStart(r, 'vorbis', types);
    const version = r.u32('Version', 'vorbis_version', { note: 'Always 0, for Vorbis I.' });
    const channels = r.u8('Channels', 'audio_channels', { note: 'How many separate sounds play at once: 2 for stereo.' });
    const rate = r.u32('Sample rate', 'audio_sample_rate', { note: 'How many samples are played per second.', show: hz });
    r.i32('Highest bit rate', 'bitrate_maximum', { note: 'The most data per second the stream takes, if whoever made it said so.', show: bitRate });
    r.i32('Usual bit rate', 'bitrate_nominal', { note: 'About how much data per second it takes.', show: bitRate });
    r.i32('Lowest bit rate', 'bitrate_minimum', { note: 'The least data per second it takes.', show: bitRate });
    const samples = (x: number) => plural(2 ** x, 'sample');
    const blocks = r.bits(
        'Block sizes',
        undefined,
        1,
        [
            [0, 4, 'Short block', 'blocksize_0', 'The size used where the sound changes suddenly. It’s stored as a power of 2.', samples],
            [4, 4, 'Long block', 'blocksize_1', 'The size used where the sound is steady, which packs better. It’s stored as a power of 2.', samples],
        ],
        'Sound is packed in blocks of two sizes, each overlapping the next.',
        (v) => `${n(2 ** (v & 15))} and ${n(2 ** (v >> 4))} samples`
    );
    const framing = r.bits('End mark', undefined, 1, [[0, 1, 'Set', 'framing_flag', 'Always 1: a check that the packet is whole.']], 'Closes the packet.', (v) => (v & 1 ? 'Present' : 'Missing'));

    if (first.length < 30) warn('The Vorbis identification header is cut short: a player can’t tell how to play the sound.');
    else {
        if (version) warn(`It says it’s version ${n(version)} of Vorbis, but there’s only 0: players refuse it.`);
        if (!channels || !rate) warn('It gives no channels or no sample rate, which Vorbis doesn’t allow: players refuse it.');
        const [short, long] = [blocks & 15, blocks >> 4];
        if (short < 6 || long > 13 || short > long)
            warn(`Its block sizes, ${n(2 ** short)} and ${n(2 ** long)} samples, aren’t ones Vorbis allows (64 to 8,192, the short one first): players refuse it.`);
        if (!(framing & 1)) warn('The Vorbis identification header has no end mark, so players refuse it.');
    }
    const heads: PacketSaid[] = [
        {
            name: 'Identification header',
            term: 'identification header',
            value: `${hz(rate)}, ${plural(channels, 'channel')}`,
            note: 'What a player must know first: how fast to play and for how many speakers.',
            parts: r.fields,
        },
    ];

    let tags: [string, string][] = [];
    let modes: boolean[] = [];
    const sizes: [number, number] = [2 ** (blocks & 15), 2 ** (blocks >> 4)];
    if (second?.[0] === 3 && starts(second, 'vorbis', 1)) {
        const c = new FieldReader(second, 0);
        headStart(c, 'vorbis', types);
        tags = comments(c, warn);
        if (c.at < second.length)
            c.bits('End mark', undefined, 1, [[0, 1, 'Set', 'framing_bit', 'Always 1: a check that the packet is whole.']], 'Closes the packet.', (v) => (v & 1 ? 'Present' : 'Missing'));
        if (c.at < second.length) rest(c, 'Left over', 'Data after the end mark, which players pass over.');
        heads.push({ name: 'Comments', term: 'comment header', value: tagsSaid(tags), note: TAGS_NOTE, parts: c.fields });
        if (third?.[0] === 5 && starts(third, 'vorbis', 1)) {
            const s = new FieldReader(third, 0);
            headStart(s, 'vorbis', types);
            const setup = vorbisSetup(third, s.at * 8, channels, warn, !detail);
            modes = setup.modes;
            s.fields.push(...setup.fields);
            if (!detail) rest(s, 'Codebooks and settings', 'Its parts aren’t shown: the file has too many streams to show them all.');
            heads.push({
                name: 'Setup',
                term: 'setup header',
                value: plural(setup.books, 'codebook'),
                note: 'The tables the sound was packed with. Vorbis has none of its own, so every file carries them. They’re packed bit by bit, so neighbors can share a byte.',
                parts: s.fields,
            });
        }
    }
    return {
        name: 'Vorbis',
        kind: 'sound',
        rate,
        channels,
        bits: 0,
        skip: 0,
        shift: 0,
        size: '',
        tags,
        heads,
        data: (start) => vorbisPacket(start, modes, sizes),
        block: (start) => rate && vorbisStart(new PackedBits(start, 0, true, true), modes, sizes),
    };
}

const OPUS_BANDS = ['Narrowband, to 4 kHz', 'Medium band, to 6 kHz', 'Wideband, to 8 kHz', 'Super-wideband, to 12 kHz', 'Fullband, to 20 kHz'];
/** RFC 6716's table 2: how a packet's configuration number says how it was packed. */
function opusConfig(v: number): string {
    const [mode, band, times] =
        v < 12
            ? ['speech (SILK)', OPUS_BANDS[v >> 2], [10, 20, 40, 60][v & 3]]
            : v < 16
              ? ['speech and music (hybrid)', OPUS_BANDS[v < 14 ? 3 : 4], [10, 20][v & 1]]
              : ['music (CELT)', OPUS_BANDS[[0, 2, 3, 4][(v - 16) >> 2]], [2.5, 5, 10, 20][v & 3]];
    return `${times} ms of ${mode}, ${band[0].toLowerCase()}${band.slice(1)}`;
}

function opusPacket(start: Uint8Array): PacketSaid {
    const r = new FieldReader(start, 0);
    const said = { name: 'Sound', note: 'A short stretch of packed sound. Its first byte says how it was packed.', parts: r.fields };
    if (!start.length) return { ...said, value: 'Empty' };
    const counts = ['1 frame', '2 frames of one size', '2 frames of different sizes', 'Any number of frames, given next'];
    const toc = r.bits(
        'How it’s packed',
        'TOC',
        1,
        [
            [3, 5, 'Configuration', 'config', 'What the sound was packed for, the pitches it keeps, and how long a frame is.', opusConfig],
            [2, 1, 'Channels', 's', 'Whether the left and right are packed as one sound or two.', { 0: 'Mono', 1: 'Stereo' }],
            [0, 2, 'Frames', 'c', 'How many frames are in the packet.', counts],
        ],
        'The packet’s table of contents. It can change from one packet to the next.',
        (v) => opusConfig(v >> 3)
    );
    if ((toc & 3) === 3 && start.length > 1)
        r.bits(
            'Frame count',
            undefined,
            1,
            [
                [0, 6, 'Frames', 'M', 'How many frames are in the packet.'],
                [6, 1, 'Padded', 'p', 'There’s filler at the packet’s end.'],
                [7, 1, 'Sizes differ', 'v', 'Each frame has its own size, given before them.'],
            ],
            'For a packet with more than two frames, or with filler.',
            (v) => plural(v & 63, 'frame')
        );
    rest(r, 'Packed sound', 'The frames, with their sizes before them where needed.');
    return { ...said, value: opusConfig(toc >> 3) };
}

function opus(packets: Uint8Array[], warn: Warn): Codec {
    const [first, second] = packets;
    const r = new FieldReader(first, 0);
    r.fixed('Signature', 'Magic Signature', 8, 'Says that the stream is Opus.');
    const version = r.u8('Version', 'Version', { note: 'The high four bits must be 0 for a player to read it.', show: (v) => `${v >> 4}.${v & 15}` });
    const channels = r.u8('Channels', 'Output Channel Count', { note: 'How many separate sounds play at once: 2 for stereo.' });
    const skip = r.u16('Skipped at the start', 'Pre-skip', { note: 'The decoder needs a moment to settle, so this much isn’t played.', show: (v) => plural(v, 'sample') });
    r.u32('Original sample rate', 'Input Sample Rate', { note: 'What the sound had before it was packed. Opus itself always plays at 48,000 Hz.', show: (v) => (v ? hz(v) : 'Not given') });
    r.i16('Volume change', 'Output Gain', { note: 'How much louder or softer to play it, stored in 256ths of a decibel.', show: (v) => (v ? `${(v / 256).toFixed(2)} dB` : 'None') });
    const family = r.pick('Channel layout', 'Channel Mapping Family', 1, { 0: 'Mono or stereo', 1: 'Surround, in Vorbis’s order', 255: 'Not said' }, 'How the channels are laid out over speakers.');
    if (first.length < 19) warn('The Opus header is cut short: a player can’t tell how to play the sound.');
    else {
        if (version >> 4) warn(`It says it’s version ${version >> 4}.${version & 15} of Ogg Opus, newer than any there is: players refuse it.`);
        if (!channels) warn('It gives no channels, which Opus doesn’t allow: players refuse it.');
        if (!family && channels > 2) warn(`It has ${channels} channels but says it’s mono or stereo: players refuse it.`);
    }
    if (family) {
        const streams = r.u8('Streams', 'Stream Count', { note: 'How many Opus streams each packet holds, one after another.' });
        const pairs = r.u8('Stereo streams', 'Coupled Count', { note: 'How many of them, the first ones, are stereo.' });
        if (first.length < 21 + channels) warn('The Opus header’s channel table is cut short: players refuse it.');
        else if (!streams || pairs > streams || streams + pairs > 255) warn(`It says ${n(pairs)} of its ${plural(streams, 'stream')} are stereo, which can’t be: players refuse it.`);
        const map = [...first.subarray(r.at, r.at + channels)];
        const from = r.at;
        r.bytes('Channel table', 'Channel Mapping', channels, 'For each channel, which decoded sound it plays; 255 is silence.');
        if (r.fields.at(-1)?.offset === from) r.fields.at(-1)!.value = map.join(', ');
        if (map.some((m) => m !== 255 && m >= streams + pairs)) warn('Its channel table names a sound that isn’t there: players refuse it.');
    }
    if (r.at < first.length) rest(r, 'Left over', 'Data after the header, which players pass over.');
    const heads: PacketSaid[] = [
        {
            name: 'Identification header',
            term: 'ID Header',
            value: plural(channels, 'channel'),
            note: 'What a player must know first: for how many speakers it is, and what to skip.',
            parts: r.fields,
        },
    ];
    let tags: [string, string][] = [];
    if (second && starts(second, 'OpusTags')) {
        const c = new FieldReader(second, 0);
        c.fixed('Signature', 'Magic Signature', 8, 'Says that these are Opus tags.');
        tags = comments(c, warn);
        if (c.at < second.length) rest(c, 'Room for more', 'Filler, or data the tags’ maker kept here. Players pass over it.');
        heads.push({ name: 'Comments', term: 'Comment Header', value: tagsSaid(tags), note: TAGS_NOTE, parts: c.fields });
    }
    return { name: 'Opus', kind: 'sound', rate: 48000, channels, bits: 0, skip, shift: 0, size: '', tags, heads, data: opusPacket };
}

const FLAC_BLOCKS: Record<number, [name: string, note: string]> = {
    0: ['Stream information', 'What a player must know first: how fast to play, for how many speakers, and how fine the samples are.'],
    1: ['Filler', 'Empty room, so tags can grow without moving the sound.'],
    2: ['A program’s own data', 'Something only one program uses.'],
    3: ['Seek table', 'Where to find moments of the sound, to jump to.'],
    4: ['Comments', TAGS_NOTE],
    5: ['Cue sheet', 'Where a CD’s tracks start.'],
    6: ['Picture', 'A picture that belongs to the sound.'],
};
const PICTURES = [
    'Other',
    'A 32 × 32 icon (PNG)',
    'Another icon',
    'Front cover',
    'Back cover',
    'Liner notes page',
    'Label of the CD or record',
    'Lead artist or soloist',
    'Artist or performer',
    'Conductor',
    'Band or orchestra',
    'Composer',
    'Lyricist or writer',
    'Recording location',
    'During recording',
    'During performance',
    'Screen capture from a video',
    'A bright colored fish',
];

/** The four bytes before each of FLAC's metadata blocks; gives its type and size. */
function blockHeader(r: FieldReader): [type: number, size: number] {
    const type = r.bits(
        'Block type',
        undefined,
        1,
        [
            [0, 7, 'Type', 'metadata block type', 'What the block holds.', (v) => FLAC_BLOCKS[v]?.[0] ?? `Unknown (${v})`],
            [7, 1, 'Last block', undefined, 'The sound comes after this one.'],
        ],
        'What the block holds, and whether more blocks follow.',
        (v) => `${FLAC_BLOCKS[v & 127]?.[0] ?? `Unknown (${v & 127})`}${v & 128 ? ', the last' : ''}`
    );
    return [type & 127, r.big('Size', undefined, 3, { note: 'How much data the block holds after this field.', show: bytesLabel })];
}

function flacBlock(bytes: Uint8Array, warn: Warn): { said: PacketSaid; tags?: [string, string][] } {
    const r = new FieldReader(bytes, 0);
    const [type, size] = blockHeader(r);
    const [name, note] = FLAC_BLOCKS[type] ?? ['Unknown block', 'A kind of block that FLAC’s specification doesn’t have.'];
    const said: PacketSaid = { name, term: 'metadata block', value: bytesLabel(size), note, parts: r.fields };
    if (4 + size !== bytes.length) warn(`The ${name.toLowerCase()} block says it holds ${bytesLabel(size)}, but its packet has ${bytesLabel(Math.max(0, bytes.length - 4))}.`);
    if (type === 4) {
        const tags = comments(r, warn);
        if (r.at < bytes.length) rest(r, 'Left over', 'Data after the tags, which players pass over.');
        return { said: { ...said, value: tagsSaid(tags) }, tags };
    }
    if (type === 6) {
        const text = (name: string, about: string) => {
            const length = r.big(`Length of the ${name.toLowerCase()}`, undefined, 4, { note: 'How many bytes of text follow.', show: bytesLabel });
            const room = Math.min(length, bytes.length - r.at);
            const value = utf8.decode(bytes.subarray(r.at, r.at + room));
            if (room > 0) r.push(field(name, r.at, room, glimpse(value, MAX_VALUE) || '(blank)', about));
            r.at += Math.max(0, room);
            return value;
        };
        const kind = PICTURES[r.big('Shows', undefined, 4, { note: 'What the picture is of.', show: (v) => PICTURES[v] ?? `Unknown (${n(v)})` })] ?? 'Picture';
        const mime = text('File type', 'The kind of picture file, as the web names it.');
        text('Description', 'What the picture shows, in words.');
        r.big('Width', undefined, 4, { note: 'In pixels; 0 when it isn’t given.' });
        r.big('Height', undefined, 4, { note: 'In pixels; 0 when it isn’t given.' });
        r.big('Color depth', undefined, 4, { note: 'How many bits a pixel’s color takes; 0 when it isn’t given.' });
        r.big('Colors', undefined, 4, { note: 'How many colors its palette has; 0 when it has no palette.' });
        const has = r.big('Picture size', undefined, 4, { note: 'How big the picture file is.', show: bytesLabel });
        if (has > bytes.length - r.at) warn('A picture runs past the end of its packet.');
        rest(r, 'Picture data', 'The picture file itself.');
        return { said: { ...said, value: `${kind}, ${mime}` } };
    }
    if (type === 3) {
        const count = Math.floor((bytes.length - r.at) / 18);
        for (let i = 0; i < Math.min(count, MAX_LISTED); i++)
            r.group(
                `Point ${n(i + 1)}`,
                'seek point',
                () => {
                    const [high, low] = [u32be(bytes, r.at), u32be(bytes, r.at + 4)];
                    const value = high === 0xffffffff && low === 0xffffffff ? 'Not used' : `Sample ${n(high * 2 ** 32 + low)}`;
                    r.push(field('Sample', r.at, 8, value, 'The first sample of the frame it points at.', undefined, `0x${hex(high)}${hex(low)}`));
                    r.at += 8;
                    r.push(field('Place', r.at, 8, `Byte ${n(u32be(bytes, r.at) * 2 ** 32 + u32be(bytes, r.at + 4))}`, 'How far the frame is from the first one.'));
                    r.at += 8;
                    r.big('Samples', undefined, 2, { note: 'How many samples the frame has.' });
                    return value;
                },
                'One moment of the sound, and where it is.'
            );
        rest(r, count > MAX_LISTED ? 'More points' : 'Left over', count > MAX_LISTED ? 'More of the same: there are too many to show one by one.' : 'Too short for another point.');
        return { said: { ...said, value: plural(count, 'point') } };
    }
    if (type === 2 && bytes.length >= 8) r.fixed('Program', 'application ID', 4, 'Four letters that say whose data it is.');
    rest(r, type === 1 ? 'Zeros' : 'Data', type === 1 ? 'Nothing: the room itself.' : 'What the block holds.');
    return { said };
}

/** FLAC's CRC of a frame's header: polynomial 07, starting at 0. */
function crc8(bytes: Uint8Array): number {
    let crc = 0;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = crc & 0x80 ? ((crc << 1) ^ 7) & 0xff : crc << 1;
    }
    return crc;
}

const FLAC_RATES: Record<number, number> = { 1: 88200, 2: 176400, 3: 192000, 4: 8000, 5: 16000, 6: 22050, 7: 24000, 8: 32000, 9: 44100, 10: 48000, 11: 96000 };
const FLAC_CHANNELS: Record<number, string> = {
    0: 'Mono',
    1: 'Stereo, left and right',
    2: '3 channels',
    3: '4 channels',
    4: '5 channels',
    5: '6 channels',
    6: '7 channels',
    7: '8 channels',
    8: 'Stereo, left and the difference',
    9: 'Stereo, the difference and right',
    10: 'Stereo, the average and the difference',
};
const FLAC_DEPTHS: Record<number, string> = { 0: 'As in the stream information', 1: '8 bits', 2: '12 bits', 4: '16 bits', 5: '20 bits', 6: '24 bits', 7: '32 bits' };

/** One FLAC frame: its header (RFC 9639, section 9.1), and the packed samples. */
function flacFrame(start: Uint8Array): PacketSaid {
    const said: PacketSaid = { name: 'Sound', term: 'frame', value: '', note: 'A stretch of samples, packed without losing any. Each can be unpacked without the others.', parts: [] };
    // The longest header is 16 bytes; a piece that's shorter may not have all of it.
    if (start.length < 16 || start[0] !== 0xff || start[1] >> 1 !== 0x7c) return said;
    const r = new FieldReader(start, 0);
    const sync = bigBits(
        r,
        'Start mark',
        'frame sync code',
        2,
        [
            [1, 15, 'Mark', 'frame sync code', 'Fifteen bits that start every frame, so a player can find the next one after damage.', (v) => h(v, 4)],
            [0, 1, 'Block size varies', 'blocking strategy', 'Whether frames can have different numbers of samples.', { 0: 'No', 1: 'Yes' }],
        ],
        'Starts every frame.',
        (v) => (v & 1 ? 'Block size varies' : 'One block size')
    );
    const sizeOf = (v: number) => (v === 1 ? 192 : v >= 8 ? 2 ** v : v >= 2 && v <= 5 ? 144 * 2 ** v : 0);
    const packed = r.bits(
        'Samples and rate',
        undefined,
        1,
        [
            [
                4,
                4,
                'Samples',
                'block size bits',
                'How many samples each channel has in this frame, as a code for the usual sizes.',
                (v) => (sizeOf(v) ? n(sizeOf(v)) : v === 6 || v === 7 ? 'Given below' : 'Reserved'),
            ],
            [
                0,
                4,
                'Sample rate',
                'sample rate bits',
                'How many samples are played per second, as a code for the usual rates.',
                (v) => (FLAC_RATES[v] ? hz(FLAC_RATES[v]) : !v ? 'As in the stream information' : v < 15 ? 'Given below' : 'Not allowed'),
            ],
        ],
        'Two codes, for the usual sizes and rates.',
        (v) => `${sizeOf(v >> 4) ? plural(sizeOf(v >> 4), 'sample') : 'Size given below'}${FLAC_RATES[v & 15] ? `, ${hz(FLAC_RATES[v & 15])}` : ''}`
    );
    r.bits(
        'Channels and depth',
        undefined,
        1,
        [
            [4, 4, 'Channels', 'channels bits', 'How many there are, and for stereo how the two were combined to pack better.', (v) => FLAC_CHANNELS[v] ?? 'Reserved'],
            [1, 3, 'Bits per sample', 'bit depth bits', 'How fine the samples are.', (v) => FLAC_DEPTHS[v] ?? 'Reserved'],
            [0, 1, 'Reserved', undefined, 'Always 0.', (v) => n(v)],
        ],
        'How the channels were combined, and how fine the samples are.',
        (v) => FLAC_CHANNELS[v >> 4] ?? 'Reserved'
    );
    const lead = Math.clz32(~(start[4] << 24));
    const width = lead < 2 ? 1 : Math.min(lead, 7);
    let coded = lead < 2 ? start[4] : start[4] & (0x7f >> width);
    for (let i = 1; i < width; i++) coded = coded * 64 + (start[4 + i] & 63);
    r.push(
        field(
            sync & 1 ? 'First sample' : 'Frame number',
            4,
            width,
            n(coded),
            `${sync & 1 ? 'How many samples come before this frame.' : 'How many frames come before this one.'} It’s stored as UTF-8 stores a letter, so small numbers take less room.`,
            'coded number',
            coded
        )
    );
    r.at += width;
    let count = sizeOf(packed >> 4);
    const more = (v: number) => plural(v + 1, 'sample');
    const sizeNote = 'How many samples each channel has in this frame, stored less 1.';
    if (packed >> 4 === 6) count = r.u8('Samples', 'uncommon block size', { note: sizeNote, show: more }) + 1;
    if (packed >> 4 === 7) count = r.big('Samples', 'uncommon block size', 2, { note: sizeNote, show: more }) + 1;
    const rateNote = 'How many samples are played per second.';
    if ((packed & 15) === 12) r.u8('Sample rate', 'uncommon sample rate', { note: rateNote, show: (v) => hz(v * 1000) });
    if ((packed & 15) === 13) r.big('Sample rate', 'uncommon sample rate', 2, { note: rateNote, show: hz });
    if ((packed & 15) === 14) r.big('Sample rate', 'uncommon sample rate', 2, { note: rateNote, show: (v) => hz(v * 10) });
    const right = crc8(start.subarray(0, r.at));
    r.u8('Header checksum', 'CRC', { note: 'Shows damage to the frame’s header.', show: (v) => `${h(v, 2)}${v === right ? '' : ` (wrong: it should be ${h(right, 2)})`}` });
    rest(r, 'Packed samples', 'For each channel, a formula that guesses each sample from those before it, and how far off it was. A checksum of the frame ends it.', 'subframes');
    return { ...said, value: count ? plural(count, 'sample') : '', parts: r.fields };
}

function flac(packets: Uint8Array[], warn: Warn): Codec {
    const [first] = packets;
    const r = new FieldReader(first, 0);
    r.u8('Mark', undefined, { note: 'Always 0x7F, before the codec’s name.', hex: true });
    r.fixed('Codec', undefined, 4, 'Says that the stream is FLAC.');
    const version = r.big('Version', undefined, 2, { note: 'Of the way FLAC is put in Ogg. Always 1.0.', show: (v) => `${v >> 8}.${v & 255}` });
    r.big('Header packets', undefined, 2, { note: 'How many more packets come before the sound; 0 when it isn’t given.' });
    const signature = r.fixed('Signature', 'fLaC', 4, 'What a FLAC file by itself starts with.');
    const [type, size] = blockHeader(r);
    const at = r.at;
    // The rate, channels, depth and length share 8 bytes: 20, 3, 5 and 36 bits.
    const b = (i: number) => first[at + 10 + i] ?? 0;
    const rate = (b(0) << 12) | (b(1) << 4) | (b(2) >> 4);
    const channels = ((b(2) >> 1) & 7) + 1;
    const bits = (((b(2) & 1) << 4) | (b(3) >> 4)) + 1;
    const total = (b(3) & 15) * 2 ** 32 + b(4) * 2 ** 24 + (b(5) << 16) + (b(6) << 8) + b(7);
    r.group(
        FLAC_BLOCKS[0][0],
        'streaminfo',
        () => {
            const sized = { show: (v: number) => (v ? bytesLabel(v) : 'Not known') };
            const least = r.big('Fewest samples per frame', undefined, 2, { note: 'How many samples per channel the smallest frame has, but for the last.' });
            const most = r.big('Most samples per frame', undefined, 2, { note: 'When it’s the same as the fewest, all the frames have one size.' });
            r.big('Smallest frame', undefined, 3, { note: 'How few bytes a frame takes once packed.', ...sized });
            r.big('Largest frame', undefined, 3, { note: 'How many bytes a frame takes once packed, for a player to set aside.', ...sized });
            const part = (name: string, value: string, note: string, raw: number) => field(name, r.at, 8, value, note, undefined, raw);
            r.push({
                ...field('Sound', r.at, 8, `${hz(rate)}, ${plural(channels, 'channel')}, ${bits}-bit`, 'Four numbers that share 8 bytes, each with only the bits it needs.'),
                children: [
                    part('Sample rate', hz(rate), 'How many samples are played per second. It takes 20 bits.', rate),
                    part('Channels', n(channels), 'How many separate sounds play at once. It takes 3 bits, stored less 1.', channels - 1),
                    part('Bits per sample', n(bits), 'How fine the samples are. It takes 5 bits, stored less 1.', bits - 1),
                    part('Samples', total ? n(total) : 'Not known', 'How long the sound is, in samples per channel. It takes 36 bits.', total),
                ],
            });
            r.at += 8;
            const md5 = [...first.subarray(r.at, r.at + 16)].map((v) => hex(v, 2)).join('');
            r.push(field('MD5 of the sound', r.at, 16, /[^0]/.test(md5) ? md5 : 'Not given', 'A fingerprint of the samples before packing, to check that they come back unchanged.', undefined, md5));
            r.at += 16;
            if (first.length >= at + 34 && (least < 16 || most < least)) warn(`It says its frames have ${n(least)} to ${plural(most, 'sample')}, which FLAC doesn’t allow: players may refuse it.`);
            return `${hz(rate)}, ${plural(channels, 'channel')}, ${bits}-bit`;
        },
        FLAC_BLOCKS[0][1]
    );
    if (first.length < at + 34) warn('The FLAC header is cut short: a player can’t tell how to play the sound.');
    else {
        if (version >> 8 !== 1) warn(`It says it’s version ${version >> 8}.${version & 255} of FLAC in Ogg, but there’s only 1.0: players may refuse it.`);
        if (signature !== 'fLaC') warn('It has no “fLaC” signature, so players refuse it.');
        if (type || size !== 34)
            warn(`Its first block should be 34 bytes of stream information, but it says it’s ${bytesLabel(size)} of ${(FLAC_BLOCKS[type]?.[0] ?? 'an unknown kind').toLowerCase()}.`);
        if (!rate) warn('It gives no sample rate, so it can’t be played as sound.');
    }
    if (r.at < first.length) rest(r, 'Left over', 'Data after the header, which players pass over.');
    const heads: PacketSaid[] = [
        { name: 'Identification header', value: `${hz(rate)}, ${plural(channels, 'channel')}, ${bits}-bit`, note: 'Says that the stream is FLAC, and what a player must know first.', parts: r.fields },
    ];
    let tags: [string, string][] = [];
    for (const packet of packets.slice(1)) {
        if (!isFlacBlock(packet)) break;
        const block = flacBlock(packet, warn);
        heads.push(block.said);
        if (block.tags) tags = [...tags, ...block.tags];
    }
    return { name: 'FLAC', kind: 'sound', rate, channels, bits, skip: 0, shift: 0, size: '', tags, heads, data: flacFrame };
}

/** Whether a FLAC packet is one of the metadata blocks before the sound: a frame starts with FF, which no block's type can be. */
export const isFlacBlock = (packet: Uint8Array) => packet.length >= 4 && packet[0] !== 0xff;

function speex(packets: Uint8Array[], warn: Warn): Codec {
    const [first, second] = packets;
    const r = new FieldReader(first, 0);
    r.fixed('Signature', 'speex_string', 8, 'Says that the stream is Speex.');
    r.fixed('Made with', 'speex_version', 20, 'The version of the Speex library that packed it.');
    r.i32('Version', 'speex_version_id', { note: 'A number for the same, for players to compare.' });
    r.i32('Header size', 'header_size', { note: 'How big this header is.', show: bytesLabel });
    const rate = r.u32('Sample rate', 'rate', { note: 'How many samples are played per second.', show: hz });
    r.pick(
        'Mode',
        'mode',
        4,
        { 0: 'Narrowband (about 8,000 Hz)', 1: 'Wideband (about 16,000 Hz)', 2: 'Ultra-wideband (about 32,000 Hz)' },
        'The range of pitches it keeps: the first is a phone call’s.'
    );
    r.i32('Mode version', 'mode_bitstream_version', { note: 'Which version of that mode’s packing it uses.' });
    const channels = r.u32('Channels', 'nb_channels', { note: 'How many separate sounds play at once: 2 for stereo.' });
    r.i32('Bit rate', 'bitrate', { note: 'How much data per second it takes, if whoever made it said so.', show: (v) => (v > 0 ? `${n(v)} bits per second` : 'Not given') });
    r.i32('Frame size', 'frame_size', { note: 'How many samples are packed together.', show: (v) => `${n(v)} samples` });
    r.yes('Bit rate varies', 'vbr', 4, 'Whether hard parts take more data than easy ones.');
    r.i32('Frames per packet', 'frames_per_packet', { note: 'How many frames each packet holds.' });
    const extra = r.u32('Extra headers', 'extra_headers', { note: 'How many more header packets follow the tags.' });
    r.i32('Reserved', 'reserved1', { note: 'Always 0.' });
    r.i32('Reserved', 'reserved2', { note: 'Always 0.' });
    if (first.length < 80) warn('The Speex header is cut short: a player can’t tell how to play the sound.');
    else if (channels !== 1 && channels !== 2) warn(`It says it has ${n(channels)} channels, but Speex only has 1 or 2: players refuse it.`);
    if (r.at < first.length) rest(r, 'Left over', 'Data after the header, which players pass over.');
    const heads: PacketSaid[] = [
        {
            name: 'Identification header',
            term: 'SpeexHeader',
            value: `${hz(rate)}, ${plural(channels, 'channel')}`,
            note: 'What a player must know first: how fast to play, and how the voice was packed.',
            parts: r.fields,
        },
    ];
    let tags: [string, string][] = [];
    if (second) {
        const c = new FieldReader(second, 0);
        tags = comments(c, warn);
        if (c.at < second.length) rest(c, 'Left over', 'Data after the tags, which players pass over.');
        heads.push({ name: 'Comments', value: tagsSaid(tags), note: TAGS_NOTE, parts: c.fields });
        for (const more of packets.slice(2, 2 + Math.min(extra, packets.length)))
            heads.push({ name: 'Extra header', value: bytesLabel(more.length), note: 'Something the stream’s maker added.', parts: [] });
    }
    return {
        name: 'Speex',
        kind: 'sound',
        rate,
        channels,
        bits: 0,
        skip: 0,
        shift: 0,
        size: '',
        tags,
        heads,
        data: plain('Sound', 'A short stretch of speech: settings for a model of a voice, packed bit by bit.'),
    };
}

/** A Theora packet of video: its first bits say whether it stands alone. */
function theoraFrame(start: Uint8Array): PacketSaid {
    // A packet of no bytes at all is a frame like the one before.
    if (!start.length) return { name: 'Frame', value: 'The same as the one before', note: 'A frame that changed nothing takes no data at all.', parts: [] };
    const r = new FieldReader(start, 0);
    const kind = (v: number) => (v ? 'Changes to the frame before' : 'Key frame');
    const first = r.bits(
        'Frame start',
        undefined,
        1,
        [
            [7, 1, 'Header packet', undefined, 'The top bit is set only in the header packets.'],
            [6, 1, 'Frame type', 'FTYPE', 'A key frame can be drawn by itself; the others need the frame before.', kind],
            [0, 6, 'Quality', 'QIS', 'Which step of the quality tables it uses, 0 to 63: higher is finer.'],
        ],
        'Says what kind of frame it is, and how fine.',
        (v) => kind((v >> 6) & 1)
    );
    rest(r, 'Packed picture', 'Which blocks changed, how they moved, and what they look like now.');
    return { name: 'Frame', value: kind((first >> 6) & 1), note: 'One frame of the video.', parts: r.fields };
}

function theora(packets: Uint8Array[], warn: Warn, detail: boolean): Codec {
    const types = { 0x80: 'Identification', 0x81: 'Comments', 0x82: 'Setup' };
    const [first, second, third] = packets;
    const r = new FieldReader(first, 0);
    headStart(r, 'theora', types);
    const major = r.u8('Major version', 'VMAJ', { note: 'Always 3: Theora grew out of a codec named VP3.' });
    const minor = r.u8('Minor version', 'VMIN', { note: 'Always 2.' });
    r.u8('Revision', 'VREV', { note: 'A newer one can still be played.' });
    const blocks = (v: number) => `${plural(v, 'block')} (${n(v * 16)} pixels)`;
    const frameWidth = r.big('Frame width', 'FMBW', 2, { note: 'What’s packed, in blocks of 16 × 16 pixels.', show: blocks }) * 16;
    const frameHeight = r.big('Frame height', 'FMBH', 2, { note: 'In the same blocks.', show: blocks }) * 16;
    const px = (v: number) => plural(v, 'pixel');
    const width = r.big('Picture width', 'PICW', 3, { note: 'The part of the frame that’s shown.', show: px });
    const height = r.big('Picture height', 'PICH', 3, { note: 'The part of the frame that’s shown.', show: px });
    const x = r.u8('Picture left', 'PICX', { note: 'How far into the frame the shown part starts.', show: px });
    const y = r.u8('Picture bottom', 'PICY', { note: 'How far above the frame’s bottom the shown part starts.', show: px });
    const rateUp = r.big('Frames', 'FRN', 4, { note: 'This many frames are shown in the seconds below.' });
    const rateDown = r.big('In seconds', 'FRD', 4, { note: 'The frame rate is the number above divided by this one.' });
    const across = r.big('Pixel width', 'PARN', 3, { note: 'The shape of a pixel, against the height below; 0 when it isn’t given.' });
    r.big('Pixel height', 'PARD', 3, { note: across ? 'Pixels are square when it’s the same as the width.' : 'The other half of the pixel’s shape; 0 when it isn’t given.' });
    r.pick('Color space', 'CS', 1, { 0: 'Not given', 1: 'Rec. 470M (American television)', 2: 'Rec. 470BG (European television)' }, 'Which exact colors its numbers stand for.');
    r.big('Bit rate', 'NOMBR', 3, { note: 'About how much data per second the video takes.', show: (v) => (v ? `${n(Math.round(v / 1000))} kbit/s` : 'Not given') });
    const settings = bigBits(
        r,
        'Quality and pixels',
        undefined,
        2,
        [
            [10, 6, 'Quality', 'QUAL', 'A hint from the encoder, 0 to 63: higher is better.'],
            [5, 5, 'Key frame shift', 'KFGSHIFT', 'How many low bits of a page’s position count the frames since a key frame.'],
            [
                3,
                2,
                'Color detail',
                'PF',
                'How much finer the brightness is than the color, which the eye sees less sharply.',
                { 0: '4:2:0, half each way', 1: 'Reserved', 2: '4:2:2, half across', 3: '4:4:4, as fine' },
            ],
            [0, 3, 'Reserved', 'Res', 'Always 0.'],
        ],
        'Three settings that share 2 bytes.',
        (v) => `Quality ${v >> 10}`
    );
    const rate = rateDown ? rateUp / rateDown : 0;
    if (first.length < 42) warn('The Theora identification header is cut short: a player can’t tell how to show the video.');
    else {
        if (major !== 3 || minor !== 2) warn(`It says it’s version ${major}.${minor} of Theora, but there’s only 3.2: players refuse it.`);
        if (!frameWidth || !frameHeight) warn('Its frames have no size, which Theora doesn’t allow: players refuse it.');
        else if (width + x > frameWidth || height + y > frameHeight)
            warn(`The picture it shows, ${n(width)} × ${n(height)} pixels, doesn’t fit in its ${n(frameWidth)} × ${n(frameHeight)} frame: a player that doesn’t check would read past the frame.`);
        if (!rate) warn('It gives no frame rate, which Theora doesn’t allow: players refuse it.');
        if (((settings >> 3) & 3) === 1 || settings & 7) warn('It uses settings that are reserved in Theora, so players refuse it.');
    }
    if (r.at < first.length) rest(r, 'Left over', 'Data after the header, which players pass over.');
    const size = `${n(width)} × ${n(height)}`;
    const heads: PacketSaid[] = [
        {
            name: 'Identification header',
            term: 'identification header',
            value: `${size}, ${Number(rate.toFixed(3))} frames per second`,
            note: 'What a player must know first: the picture’s size and how fast to show it.',
            parts: r.fields,
        },
    ];
    let tags: [string, string][] = [];
    if (second?.[0] === 0x81 && starts(second, 'theora', 1)) {
        const c = new FieldReader(second, 0);
        headStart(c, 'theora', types);
        tags = comments(c, warn);
        if (c.at < second.length) rest(c, 'Left over', 'Data after the tags, which players pass over.');
        heads.push({ name: 'Comments', term: 'comment header', value: tagsSaid(tags), note: TAGS_NOTE, parts: c.fields });
        if (third?.[0] === 0x82 && starts(third, 'theora', 1)) {
            const s = new FieldReader(third, 0);
            headStart(s, 'theora', types);
            if (detail) s.fields.push(...theoraSetup(third, s.at * 8, warn, false));
            else rest(s, 'Tables', 'Their parts aren’t shown: the file has too many streams to show them all.');
            heads.push({
                name: 'Setup',
                term: 'setup header',
                value: bytesLabel(third.length),
                note: 'The tables the video was packed with. They’re packed bit by bit, so neighbors can share a byte.',
                parts: s.fields,
            });
        }
    }
    return { name: 'Theora', kind: 'video', rate, channels: 0, bits: 0, skip: 0, shift: (settings >> 5) & 31, size, tags, heads, data: theoraFrame };
}

/** Works out a stream's codec from its first packets, which start with its name; `detail` breaks out its tables too. */
export function identify(packets: Uint8Array[], warn: Warn, detail: boolean): Codec {
    const first = packets[0] ?? new Uint8Array();
    if (first[0] === 1 && starts(first, 'vorbis', 1)) return vorbis(packets, warn, detail);
    if (starts(first, 'OpusHead')) return opus(packets, warn);
    if (first[0] === 0x7f && starts(first, 'FLAC', 1)) return flac(packets, warn);
    if (starts(first, 'Speex   ')) return speex(packets, warn);
    if (first[0] === 0x80 && starts(first, 'theora', 1)) return theora(packets, warn, detail);
    // Ogg Skeleton (https://wiki.xiph.org/Ogg_Skeleton_3): a stream that only describes the others.
    const skeleton = starts(first, 'fishead\0');
    return {
        name: skeleton ? 'Skeleton' : 'Unknown',
        kind: 'other',
        rate: 0,
        channels: 0,
        bits: 0,
        skip: 0,
        shift: 0,
        size: '',
        tags: [],
        heads: first.length
            ? [
                  {
                      name: 'First packet',
                      value: quoted(glimpse(textOf(first.subarray(0, 8)).replace(/[^ -~]/g, '·'))),
                      note: skeleton ? 'Says that this stream describes the others, to make jumping around easier.' : 'Every codec puts its name here, but this isn’t one that .chimera knows.',
                      parts: [],
                  },
              ]
            : [],
        data: plain('Packet', skeleton ? 'What one of the other streams is.' : 'What it holds depends on the codec.'),
    };
}
