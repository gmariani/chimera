import { bytesLabel, field } from '../core/bytes';
import { FieldReader, n, numberText, plural, type BitPart } from '../core/field-reader';
import { Listed } from '../core/listed';
import type { Field } from '../core/types';
import type { ChunkSaid, RiffChunk } from './riff-fields';
import { languageName } from './win-resources';

/**
 * The parts of an AVI video that are its own, as fields: the main header, a stream's header, the palette changes and the
 * indexes, old and OpenDML's. The terms are the names of Windows' structures (AVIMAINHEADER, AVISTREAMHEADER,
 * AVIOLDINDEX, AVISUPERINDEX, AVISTDINDEX in aviriff.h; AVIPALCHANGE in vfw.h) and, for the screen's properties, of
 * OpenDML's AVI File Format Extensions 1.02. See avi.ts.
 */

const MAIN_FLAGS: BitPart[] = [
    [4, 1, 'Has an index', 'AVIF_HASINDEX', 'There’s an index at the end of the file.'],
    [5, 1, 'Follow the index', 'AVIF_MUSTUSEINDEX', 'The index says what order to play the chunks in, not where they are in the file.'],
    [8, 1, 'Interleaved', 'AVIF_ISINTERLEAVED', 'The sound and the pictures take turns, so that both can be read as they play.'],
    [11, 1, 'Trust the key frames', 'AVIF_TRUSTCKTYPE', 'The index is right about which frames are key frames.'],
    [16, 1, 'Capture file', 'AVIF_WASCAPTUREFILE', 'The file was set aside on the disc beforehand, to record video into.'],
    [17, 1, 'Copyrighted', 'AVIF_COPYRIGHTED', 'What’s in it is copyrighted, so programs shouldn’t let people copy it.'],
];
const STREAM_FLAGS: BitPart[] = [
    [0, 1, 'Off at first', 'AVISF_DISABLED', 'Players shouldn’t play this stream unless they’re asked to.'],
    [16, 1, 'Palette changes', 'AVISF_VIDEO_PALCHANGES', 'The colors change as the video plays.'],
];
const INDEX_FLAGS: BitPart[] = [
    [0, 1, 'A group', 'AVIIF_LIST', 'It’s a list of chunks (“rec ”), not one chunk.'],
    [4, 1, 'Key frame', 'AVIIF_KEYFRAME', 'It can be drawn by itself, without the frames before it. A player that jumps starts from one of these.'],
    [8, 1, 'Takes no time', 'AVIIF_NO_TIME', 'It doesn’t count toward the stream’s time, such as a palette change.'],
    [16, 12, 'For the codec', 'AVIIF_COMPRESSOR', 'Up to the program that compressed the stream.', (v) => (v ? n(v) : 'None')],
];
const TYPES: Record<string, string> = { vids: 'Video', auds: 'Sound', txts: 'Subtitles', mids: 'MIDI' };

export interface MainHeader {
    frames: number;
    streams: number;
    width: number;
    height: number;
    microseconds: number;
}

export function mainHeader(r: FieldReader, end: number): MainHeader {
    const microseconds = r.u32('Time per frame', 'dwMicroSecPerFrame', {
        show: (v) => `${n(v)} µs${v ? ` (${numberText(Number((1e6 / v).toPrecision(4)))} frames per second)` : ''}`,
        note: 'How long each frame shows, in millionths of a second.',
    });
    r.u32('Bytes per second', 'dwMaxBytesPerSec', { show: bytesLabel, note: 'The most data that a second of the movie takes, for a player to know if the disc is fast enough.' });
    r.u32('Alignment', 'dwPaddingGranularity', { show: (v) => (v ? bytesLabel(v) : 'None'), note: 'Chunks are padded to start at multiples of this.' });
    r.bits('Flags', 'dwFlags', 4, MAIN_FLAGS, 'What a player should know before it starts.');
    const frames = r.u32('Frames', 'dwTotalFrames', { note: 'How many frames the video has. In a file of several parts, only the first part’s are counted.' });
    r.u32('Initial frames', 'dwInitialFrames', { note: 'How many frames ahead of the video the sound starts, in files that interleave them. Otherwise 0.' });
    const streams = r.u32('Streams', 'dwStreams', { note: 'How many streams the movie has. One video and one sound make 2.' });
    r.u32('Buffer size', 'dwSuggestedBufferSize', { show: (v) => (v ? bytesLabel(v) : 'Not given'), note: 'How much memory a player should set aside for reading. It should hold the biggest chunk.' });
    const width = r.u32('Width', 'dwWidth', { show: (v) => plural(v, 'pixel'), note: 'How wide the movie is.' });
    const height = r.u32('Height', 'dwHeight', { show: (v) => plural(v, 'pixel'), note: 'How high the movie is.' });
    if (r.at + 16 <= end) r.bytes('Reserved', 'dwReserved', 16, 'Not used. It should be zeros, but some tools leave whatever was in memory.');
    return { microseconds, frames, streams, width, height };
}

/** A stream's header, of at least 48 bytes. */
export function streamHeader(r: FieldReader, end: number): void {
    const code = (v: number) => String.fromCharCode(v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24).replace(/\0/g, '');
    const scale = r.u32At(r.at + 20);
    const sound = r.u32At(r.at) === 0x73647561;
    r.u32('Type', 'fccType', { show: (v) => (TYPES[code(v)] ? `${TYPES[code(v)]} (${code(v)})` : code(v)), note: 'What the stream holds.' });
    r.u32('Handler', 'fccHandler', { show: (v) => (/^[ -~]+$/.test(code(v)) ? code(v) : v ? n(v) : 'Not given'), note: 'Which codec should play it, by its four letters.' });
    r.bits('Flags', 'dwFlags', 4, STREAM_FLAGS, 'What a player should know about the stream.');
    r.u16('Priority', 'wPriority', { note: 'Of several streams of a type, the one with the highest plays unless another is picked.' });
    r.u16('Language', 'wLanguage', { show: (v) => (v ? languageName(v) : 'Not given'), note: 'What language it’s in, by Windows’ number for it.' });
    r.u32('Initial frames', 'dwInitialFrames', { note: 'How many frames ahead of the video this sound is stored. Otherwise 0.' });
    r.u32('Scale', 'dwScale', { note: 'The rate is divided by this, so that rates that aren’t whole can be given exactly.' });
    r.u32('Rate', 'dwRate', {
        show: (v) => `${n(v)}${scale ? ` (${numberText(Number((v / scale).toPrecision(5)))} per second)` : ''}`,
        note: `Divided by the scale, how many ${sound ? 'samples or blocks of sound' : 'frames'} play per second.`,
    });
    r.u32('Start', 'dwStart', { note: 'When the stream starts, counted in the units that the rate counts.' });
    r.u32('Length', 'dwLength', { note: 'How long the stream is, counted in the units that the rate counts.' });
    r.u32('Buffer size', 'dwSuggestedBufferSize', { show: (v) => (v ? bytesLabel(v) : 'Not given'), note: 'How much memory a player should set aside for the stream’s biggest chunk.' });
    r.u32('Quality', 'dwQuality', { show: (v) => (v === 0xffffffff ? 'The codec’s usual' : n(v)), note: 'How well it was compressed, from 0 to 10,000.' });
    r.u32('Sample size', 'dwSampleSize', {
        show: (v) => (v ? bytesLabel(v) : 'It varies'),
        note: 'How big each unit of the stream is: a block of sound. 0 is for units that differ in size, as video’s do.',
    });
    if (r.at + 8 <= end)
        r.group(
            'Place',
            'rcFrame',
            () => {
                const left = r.i16('Left', 'left', { note: 'In pixels from the movie’s left edge.' });
                const top = r.i16('Top', 'top', { note: 'In pixels from the movie’s top edge.' });
                const right = r.i16('Right', 'right', { note: 'In pixels from the movie’s left edge.' });
                const bottom = r.i16('Bottom', 'bottom', { note: 'In pixels from the movie’s top edge.' });
                return right > left && bottom > top ? `${right - left} × ${bottom - top}, at ${left}, ${top}` : 'Not given';
            },
            'Where in the movie this stream’s picture goes.'
        );
}

/** A palette change: colors to use from here on. */
export function paletteChange(c: RiffChunk, r: FieldReader, stream: number): ChunkSaid {
    const said = { name: `Stream ${stream}: palette change`, note: 'New colors for the frames that follow.' };
    if (c.size < 4) return { ...said, value: bytesLabel(c.size) };
    const first = r.u8('First color', 'bFirstEntry', { note: 'The number of the first color that changes.' });
    const count = r.u8('Colors', 'bNumEntries', { show: (v) => n(v || 256), note: 'How many colors change. 0 stands for 256.' }) || 256;
    r.u16('Flags', 'wFlags', { note: 'Not used, so 0.' });
    const fit = Math.min(count, Math.floor((c.end - r.at) / 4));
    for (let i = 0; i < fit; i++) r.color(`Color ${first + i}`, 'peNew', 'The color’s red, green and blue, and a byte of flags.');
    return { ...said, value: `${plural(count, 'color')} from ${first}`, rest: ['Not read', 'More than the colors it says it has.'] };
}

/** The old index's entries, 16 bytes each. */
export function indexFields(data: Uint8Array, c: RiffChunk): Field[] {
    const list = new Listed('More entries', '_avioldindex_entry', { fields: 12_000, files: 3_000 });
    const count = Math.floor(c.size / 16);
    for (let k = 0; k < count; k++) {
        const r = new FieldReader(data, c.start + k * 16);
        const id = String.fromCharCode(...data.subarray(r.at, r.at + 4));
        const key = r.u32At(r.at + 4) & 0x10 && /^\d\d[dD]/.test(id);
        list.add(
            {
                name: `Entry ${n(k + 1)}`,
                offset: r.at,
                length: 16,
                value: `${id}, ${bytesLabel(r.u32At(r.at + 12))}${key ? ', key frame' : ''}`,
                note: 'Where one chunk of the movie is.',
                term: '_avioldindex_entry',
            },
            () => {
                r.fixed('Chunk', 'dwChunkId', 4, 'The chunk’s ID: which stream it’s for, by number, and what it holds.');
                r.bits('Flags', 'dwFlags', 4, INDEX_FLAGS, 'What a player should know before it reads the chunk.');
                r.u32('Place', 'dwOffset', { note: 'Where the chunk is, counted from the word “movi” at the start of the movie data. Some programs count from the start of the file.' });
                r.u32('Size', 'dwSize', { show: bytesLabel, note: 'How much data the chunk has.' });
                return r.fields;
            }
        );
    }
    const left = c.size - count * 16;
    if (left) list.fields.push(field('Left over', c.end - left, left, bytesLabel(left), 'Too short for another entry.'));
    return list.fields;
}

const INDEX_KINDS: Record<number, string> = { 0: 'An index of indexes', 1: 'An index of chunks', 2: 'An index of timed chunks', 0x80: 'Data' };

/** OpenDML's index: of the stream's other indexes ("indx"), or of a stretch of its chunks ("ix00"). */
export function openDmlIndex(c: RiffChunk, r: FieldReader): ChunkSaid {
    if (c.size < 24) return { name: 'Index', value: bytesLabel(c.size), note: 'Where the stream’s chunks are, but too short to read.' };
    const { data } = r;
    const words = r.u16('Entry size', 'wLongsPerEntry', { show: (v) => bytesLabel(v * 4), note: 'How big each entry is, stored as how many 4-byte words it has.' });
    r.pick('Subtype', 'bIndexSubType', 1, { 0: 'Usual', 1: 'With each field’s place' }, 'Interlaced video has two fields per frame, and an index can say where the second is.');
    const kind = r.pick('Type', 'bIndexType', 1, INDEX_KINDS, 'What the entries point at.');
    const used = r.u32('Entries', 'nEntriesInUse', { note: 'How many entries are used. There can be room for more after them.' });
    r.fixed('Chunks', 'dwChunkId', 4, 'The ID of the chunks it’s about.');
    const big = (name: string, term: string, at: number, note: string) => {
        const v = r.u32At(at) + r.u32At(at + 4) * 2 ** 32;
        return field(name, at, 8, `byte ${n(v)}`, note, term, v);
    };
    const superIndex = kind === 0;
    if (superIndex) r.bytes('Reserved', 'dwReserved', 12, 'Always 0.');
    else {
        r.push(big('Counts from', 'qwBaseOffset', r.at, 'The place in the file that every entry counts from.'));
        r.at += 8;
        r.u32('Reserved', 'dwReserved_3', { note: 'Always 0.' });
    }
    const size = superIndex ? 16 : 8;
    // The entries have the size this reads, or they're left whole.
    if (kind < 2 && words * 4 === size) {
        const count = Math.min(used, Math.floor((c.end - r.at) / size));
        const list = new Listed('More entries', 'aIndex', { fields: 3_000, files: 1_000 });
        for (let k = 0; k < count; k++) {
            const e = new FieldReader(data, r.at + k * size);
            const value = superIndex ? plural(e.u32At(e.at + 12), 'unit') : `${bytesLabel(e.u32At(e.at + 4) & 0x7fffffff)}${e.u32At(e.at + 4) >>> 31 ? '' : ', key frame'}`;
            list.add(
                {
                    name: `Entry ${n(k + 1)}`,
                    offset: e.at,
                    length: size,
                    value,
                    note: superIndex ? 'Where one of the stream’s other indexes is.' : 'Where one of the stream’s chunks is.',
                    term: 'aIndex',
                },
                () => {
                    if (superIndex) {
                        e.push(big('Place', 'qwOffset', e.at, 'Where that index is, from the start of the file.'));
                        e.at += 8;
                        e.u32('Size', 'dwSize', { show: bytesLabel, note: 'How big that index is.' });
                        e.u32('Length', 'dwDuration', { note: 'How much of the stream it covers, in the units the stream’s rate counts.' });
                    } else {
                        e.u32('Place', 'dwOffset', { note: 'Where the chunk’s data starts, from the place the index counts from.' });
                        e.bits(
                            'Size',
                            'dwSize',
                            4,
                            [
                                [0, 31, 'Size', 'AVISTDINDEX_SIZEMASK', 'How much data the chunk has.', bytesLabel],
                                [31, 1, 'Needs the frame before', 'AVISTDINDEX_DELTAFRAME', 'It isn’t a key frame, so it can’t be drawn by itself.'],
                            ],
                            'How big the chunk is, and in the top bit whether it’s a key frame.',
                            (v) => bytesLabel(v & 0x7fffffff)
                        );
                    }
                    return e.fields;
                }
            );
        }
        r.fields.push(...list.fields);
        r.at += count * size;
    }
    return {
        name: superIndex ? 'Index of indexes' : 'Index of a stretch',
        value: plural(used, 'entry'),
        note: superIndex ? 'Where the stream’s other indexes are, each for a stretch of the movie (OpenDML).' : 'Where a stretch of the stream’s chunks are (OpenDML).',
        rest: ['Room for more', 'Entries that aren’t used.'],
    };
}

/** OpenDML's properties of the screen the video was made for. */
export function screenProperties(c: RiffChunk, r: FieldReader): ChunkSaid | null {
    if (c.size < 36) return null;
    const pixels = (v: number) => plural(v, 'pixel');
    const rows = (v: number) => plural(v, 'row');
    r.pick('Kind', 'VideoFormatToken', 4, { 0: 'Unknown', 1: 'PAL, square pixels', 2: 'PAL, CCIR 601', 3: 'NTSC, square pixels', 4: 'NTSC, CCIR 601' }, 'What kind of video signal it was.');
    r.pick('Standard', 'VideoStandard', 4, { 0: 'Unknown', 1: 'PAL', 2: 'NTSC', 3: 'SECAM' }, 'Which television standard it follows.');
    r.u32('Refresh rate', 'dwVerticalRefreshRate', { show: (v) => `${n(v)} Hz`, note: 'How many times a second the screen is drawn.' });
    r.u32('Whole width', 'dwHTotalInT', { show: pixels, note: 'How wide the signal is, with the part that never shows.' });
    r.u32('Whole height', 'dwVTotalInLines', { show: rows, note: 'How high the signal is, with the part that never shows.' });
    r.u32('Shape', 'dwFrameAspectRatio', { show: (v) => `${v >>> 16}:${v & 0xffff}`, note: 'How wide the picture should look for its height, whatever its pixels.' });
    r.u32('Width', 'dwFrameWidthInPixels', { show: pixels, note: 'How wide the picture is.' });
    r.u32('Height', 'dwFrameHeightInLines', { show: rows, note: 'How high the picture is.' });
    const count = r.u32('Fields per frame', 'nbFieldPerFrame', { note: 'Interlaced video sends each frame as two fields, one with the odd rows and one with the even. Otherwise there’s one.' });
    const fit = Math.min(count, 2, Math.floor((c.end - r.at) / 32));
    for (let i = 0; i < fit; i++)
        r.group(
            `Field ${i + 1}`,
            'FieldInfo',
            () => {
                const h = r.u32('Stored height', 'CompressedBMHeight', { show: rows, note: 'How high the picture is as it’s stored.' });
                const w = r.u32('Stored width', 'CompressedBMWidth', { show: pixels, note: 'How wide the picture is as it’s stored.' });
                r.u32('Shown height', 'ValidBMHeight', { show: rows, note: 'How much of the height is really picture.' });
                r.u32('Shown width', 'ValidBMWidth', { show: pixels, note: 'How much of the width is really picture.' });
                r.u32('Shown from the left', 'ValidBMXOffset', { show: pixels, note: 'Where the picture starts, from the left.' });
                r.u32('Shown from the top', 'ValidBMYOffset', { show: rows, note: 'Where the picture starts, from the top.' });
                r.u32('Left of the signal', 'VideoXOffsetInT', { show: pixels, note: 'Where in the signal the picture starts, from the left.' });
                r.u32('First row', 'VideoYValidStartLine', { note: 'Which row of the signal the picture starts on.' });
                return `${n(w)} × ${n(h)}`;
            },
            'How this field is stored.'
        );
    return { name: 'Screen', note: 'What the video should look like on a screen (OpenDML).', rest: ['Not read', 'More than the fields it says it has.'] };
}
