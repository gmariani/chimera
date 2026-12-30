import { Bytes, bytesLabel, field } from '../../core/bytes';
import { type Budget, FieldReader, n, plural } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { AudioClip, Field, FormatParser, VideoFrame } from '../../core/types';
import { decodeIma, decodeWestwood, imaSample, wav } from './adpcm';
import { stepBudget, stepFields } from '../../core/steps';
import { adpcmSteps, blockSteps, lcwSteps } from './steps';
import { lcw } from './compression';
import { expandPalette, paletteField } from './vga';
import { append } from '../../core/math';

/**
 * Westwood's VQA video: an IFF file of big-endian chunks. TD and RA use
 * version 2: each frame is a grid of small blocks (4 × 2 pixels, or 4 × 4),
 * and each block is either one color or an entry in a codebook of blocks.
 * A full codebook comes first; after that, each frame carries a slice of the
 * next one, which replaces the current codebook once all its slices are in
 * (every "codebook interval" frames). Sound is interleaved, chunk by chunk.
 *
 * Sound is IMA ADPCM (SND2), Westwood ADPCM (SND1) or raw (SND0). In stereo,
 * version 2 alternates bytes between the channels; version 3 puts each chunk's
 * left channel in its first half and the right in its second.
 *
 * High-color movies (flag 0x10) are Tiberian Sun's, version 3, and Dune
 * 2000's, which say version 2: the codebook holds 15-bit RGB pixels, there's no
 * palette (the header's color count is 0), and each frame is a list of 16-bit
 * commands (VPRZ, VPTR) that skip blocks (keeping the last frame's) or write
 * codebook blocks, one or many times. The Multimedia Wiki's VQA page
 * (https://wiki.multimedia.cx/index.php/VQA) has Dune 2000's movies as "version
 * 2, but HiColor"; the flag is the only thing in the header that tells.
 *
 * The header's and the frame index's names are Westwood's own (VQAFILE.H, in the
 * Red Alert source Electronic Arts released, GPL 3:
 * https://github.com/electronicarts/CnC_Red_Alert), and what the later movies
 * keep in its spare bytes is from the wiki page.
 *
 * What CINF says (its count, the shortest stretch between codebooks, and each
 * codebook's frame and packed size) isn't described anywhere we know of. It was
 * worked out from the 46 high-color movies at hand that have one, by comparing
 * it with where their codebooks are and how long: all of them agree. PINF, in
 * some of Red Alert's, is the same for palettes: their count, and the frame each
 * comes with. It agrees with the palettes, and with the frame index's marks for
 * them, in the 14 movies that have one, though only one of those has a second
 * palette (at its frame 96, counting from 0).
 *
 * The released Red Alert source doesn't help with either: it has the player, not
 * the tool that made the movies. VQAFILE.H doesn't list them, and the player's
 * loader (WINVQ/VQA32/LOADER.CPP) skips every chunk it doesn't know. To jump to
 * a frame, it finds the palette by the frame index's marks (VQAFINF_PAL).
 */

/** Each kind of chunk: its plain name, and what it's for. */
const CHUNKS: Record<string, [name: string, note: string]> = {
    VQHD: ['Header', 'The movie’s size, speed and sound.'],
    FINF: ['Index of frames', 'Where each frame starts, so a player can jump to one.'],
    VQFR: ['Frame', 'One picture of the movie: what to add to the codebook, new colors, and which block goes where.'],
    VQFL: ['Changes before a frame', 'A codebook and colors for the frames after this.'],
    VQFK: ['Key frame', 'A frame that doesn’t need the ones before it.'],
    SND0: ['Sound', 'A stretch of sound, not packed.'],
    SND1: ['Sound', 'A stretch of sound, packed with Westwood’s own ADPCM.'],
    SND2: ['Sound', 'A stretch of sound, packed with IMA ADPCM: 4 bits for each 16-bit sample.'],
    SN2J: ['Before the sound', 'It isn’t known what this is for, and a player can skip it. It comes before some of the sound chunks.'],
    PINF: ['Palette information', 'Which frames bring new colors. Red Alert’s own player skips this: the index of frames marks the same ones.'],
    PINH: ['Palette information header', 'How many palettes the movie has.'],
    PIND: ['List of palettes', 'The frame each of the movie’s palettes is first used for.'],
    CBF0: ['Whole codebook', 'Every block the next frames are built from, one after another.'],
    CBFZ: ['Whole codebook', 'Every block the next frames are built from, packed with LCW.'],
    CBP0: ['Part of the next codebook', 'One slice of the blocks for later frames. The new codebook is used once all its slices are here.'],
    CBPZ: ['Part of the next codebook', 'One slice of the blocks for later frames, packed with LCW. The slices are joined, then unpacked, and the new codebook is used from then on.'],
    CPL0: ['Palette', 'New colors for the movie, from this frame on.'],
    CPLZ: ['Palette', 'New colors for the movie, from this frame on, packed with LCW.'],
    VPT0: ['Which block goes where', 'A 2-byte number for each block of the picture: one in the codebook, or a single color. All the low bytes come first, then all the high ones.'],
    VPTZ: [
        'Which block goes where',
        'A 2-byte number for each block of the picture: one in the codebook, or a single color. All the low bytes come first, then all the high ones, and it’s all packed with LCW.',
    ],
    VPTR: ['Which block goes where', 'Commands of 2 bytes that put blocks of the codebook in the picture, or leave what’s there.'],
    VPRZ: ['Which block goes where', 'Commands of 2 bytes that put blocks of the codebook in the picture, or leave what’s there, packed with LCW.'],
    CINF: ['Codebook information', 'Which frames bring a new codebook. Playing the movie from the start doesn’t need it.'],
    CINH: ['Codebook information header', 'How many codebooks the movie has, and how close together they come.'],
    CIND: ['List of codebooks', 'Each codebook of the movie: the frame it’s first used for, and its size.'],
};
const OTHER: [string, string] = ['Other chunk', 'Not a kind .chimera knows. A player skips it.'];

/** Children are only listed for these: a VQFR is a container of sub-chunks. */
const CONTAINERS = new Set(['VQFR', 'VQFL']);
const MAX_LISTED = 20_000;
/** An entry of CIND: a frame (2 bytes) and a size (4). */
const CODEBOOK_ENTRY = 6;
/** An entry of PIND: a frame. */
const PALETTE_ENTRY = 2;
/** What's inside a chunk is broken down for as many of these fields as fit; past them, chunks are named whole. */
const MOST_FIELDS = 30_000;

interface Chunk {
    id: string;
    start: number;
    end: number;
}

interface Header {
    version: number;
    frames: number;
    width: number;
    height: number;
    blockWidth: number;
    blockHeight: number;
    interval: number;
}

/**
 * Plays the frames in order, keeping the codebook and palette as it goes.
 * Going back starts again from the first frame, but frames before the one
 * wanted only have their codebook and palette changes applied, which is quick.
 */
class Decoder {
    private codebook!: Uint8Array;
    private slices: Uint8Array[] = [];
    private compressedSlices = false;
    private countdown = 0;
    private palette = new Uint8Array(768);
    private position = -1;
    private readonly blockSize: number;
    private readonly pointers: Uint8Array;
    /** A block pointer's high byte that means "one color: the low byte" instead of a codebook entry. */
    private readonly solid: number;

    constructor(
        private readonly data: Uint8Array,
        private readonly header: Header,
        private readonly frames: Chunk[][]
    ) {
        this.blockSize = header.blockWidth * header.blockHeight;
        this.pointers = new Uint8Array((header.width / header.blockWidth) * (header.height / header.blockHeight) * 2);
        this.solid = header.blockHeight === 4 ? 0xff : 0x0f;
        this.reset();
    }

    private reset() {
        this.codebook = new Uint8Array(0x10000 * this.blockSize);
        this.slices = [];
        this.countdown = this.header.interval;
        this.palette = new Uint8Array(768);
        this.position = -1;
    }

    private body(c: Chunk) {
        return this.data.subarray(c.start, c.end);
    }

    private unpack(c: Chunk, size: number): Uint8Array {
        const out = new Uint8Array(size);
        const written = lcw(this.body(c), out);
        return out.subarray(0, written);
    }

    /** Applies one frame's changes; draws it if `pixels` is given. */
    private step(index: number, pixels?: Uint8Array) {
        const chunks = this.frames[index];
        for (const c of chunks) {
            if (c.id === 'CPL0' || c.id === 'CPLZ') {
                const six = c.id === 'CPLZ' ? this.unpack(c, 768) : this.body(c);
                this.palette = new Uint8Array(768);
                this.palette.set(expandPalette(six.subarray(0, 768)));
            } else if (c.id === 'CBF0') {
                this.codebook.set(this.body(c).subarray(0, this.codebook.length));
            } else if (c.id === 'CBFZ') {
                this.codebook.set(this.unpack(c, this.codebook.length));
            }
        }
        const vectors = chunks.find((c) => c.id === 'VPTZ' || c.id === 'VPT0' || c.id === 'VPTR');
        if (pixels && vectors) this.draw(vectors, pixels);
        // A finished set of slices takes over after this frame is drawn.
        const slice = chunks.find((c) => c.id === 'CBP0' || c.id === 'CBPZ');
        if (slice) {
            this.slices.push(this.body(slice));
            this.compressedSlices = slice.id === 'CBPZ';
            if (--this.countdown <= 0) {
                const joined = new Uint8Array(this.slices.reduce((n, s) => n + s.length, 0));
                let at = 0;
                for (const s of this.slices) {
                    joined.set(s, at);
                    at += s.length;
                }
                if (this.compressedSlices) lcw(joined, this.codebook);
                else this.codebook.set(joined.subarray(0, this.codebook.length));
                this.slices = [];
                this.countdown = this.header.interval;
            }
        }
    }

    private draw(vectors: Chunk, pixels: Uint8Array) {
        const { width, blockWidth, blockHeight } = this.header;
        const pointers = this.pointers;
        if (vectors.id === 'VPTZ') {
            pointers.fill(0);
            lcw(this.body(vectors), pointers);
        } else {
            pointers.set(this.body(vectors).subarray(0, pointers.length));
        }
        // Low bytes of every pointer, then all the high bytes.
        const half = pointers.length / 2;
        const across = width / blockWidth;
        for (let i = 0; i < half; i++) {
            const lo = pointers[i];
            const hi = pointers[half + i];
            const x = (i % across) * blockWidth;
            const y = Math.floor(i / across) * blockHeight;
            if (hi === this.solid) {
                for (let row = 0; row < blockHeight; row++) pixels.fill(lo, (y + row) * width + x, (y + row) * width + x + blockWidth);
            } else {
                let from = ((hi << 8) | lo) * this.blockSize;
                for (let row = 0; row < blockHeight; row++, from += blockWidth) pixels.set(this.codebook.subarray(from, from + blockWidth), (y + row) * width + x);
            }
        }
    }

    frame(index: number): VideoFrame {
        if (index <= this.position) this.reset();
        while (this.position < index - 1) this.step(++this.position);
        const pixels = new Uint8Array(this.header.width * this.header.height);
        this.step(++this.position, pixels);
        return { pixels, palette: this.palette };
    }
}

/** Version 3 high-color movies: a 15-bit codebook and run-length block commands, drawn over the last frame. */
class HighColorDecoder {
    private codebook = new Uint16Array(0);
    private screen: Uint16Array;
    private position = -1;
    private readonly commands: Uint8Array;
    private readonly blockSize: number;
    private readonly across: number;
    private readonly blocks: number;

    constructor(
        private readonly data: Uint8Array,
        private readonly header: Header,
        private readonly frames: Chunk[][]
    ) {
        this.blockSize = header.blockWidth * header.blockHeight;
        this.across = header.width / header.blockWidth;
        this.blocks = this.across * (header.height / header.blockHeight);
        this.screen = new Uint16Array(header.width * header.height);
        // At most a command and a byte per block.
        this.commands = new Uint8Array(this.blocks * 3 + 64);
        this.reset();
    }

    private reset() {
        this.codebook = new Uint16Array(0x2000 * this.blockSize);
        this.screen.fill(0);
        this.position = -1;
    }

    private bytes(c: Chunk, out: Uint8Array): Uint8Array {
        const body = this.data.subarray(c.start, c.end);
        if (!c.id.endsWith('Z')) return body;
        return out.subarray(0, lcw(body, out));
    }

    private block(index: number, at: number) {
        const { width, blockWidth, blockHeight } = this.header;
        if (at >= this.blocks) return;
        const x = (at % this.across) * blockWidth;
        const y = Math.floor(at / this.across) * blockHeight;
        let from = (index & 0x1fff) * this.blockSize;
        for (let row = 0; row < blockHeight; row++, from += blockWidth) this.screen.set(this.codebook.subarray(from, from + blockWidth), (y + row) * width + x);
    }

    private step(index: number) {
        for (const c of this.frames[index]) {
            if (c.id === 'CBF0' || c.id === 'CBFZ') {
                const raw = this.bytes(c, new Uint8Array(this.codebook.length * 2));
                this.codebook = new Uint16Array(this.codebook.length);
                for (let i = 0; i + 1 < raw.length && i / 2 < this.codebook.length; i += 2) this.codebook[i / 2] = raw[i] | (raw[i + 1] << 8);
            }
        }
        const vectors = this.frames[index].find((c) => c.id === 'VPRZ' || c.id === 'VPTR');
        if (!vectors) return;
        const src = this.bytes(vectors, this.commands);
        let at = 0;
        for (let s = 0; s + 1 < src.length && at < this.blocks;) {
            const command = src[s] | (src[s + 1] << 8);
            s += 2;
            const run = 2 * (((command >> 8) & 0x1f) + 1);
            switch (command >> 13) {
                case 0: // Skip blocks: they keep the last frame's picture.
                    at += command & 0x1fff;
                    break;
                case 1: // One block, many times.
                    for (let i = 0; i < run; i++) this.block(command & 0xff, at++);
                    break;
                case 2: // One block, then as many more as listed, a byte each.
                    this.block(command & 0xff, at++);
                    for (let i = 0; i < run; i++) this.block(src[s++], at++);
                    break;
                case 3:
                case 4: // One block, once.
                    this.block(command & 0x1fff, at++);
                    break;
                case 5:
                case 6: {
                    // One block, as many times as the next byte says.
                    const count = src[s++];
                    for (let i = 0; i < count; i++) this.block(command & 0x1fff, at++);
                    break;
                }
                default:
                    s = src.length;
            }
        }
    }

    frame(index: number): VideoFrame {
        if (index <= this.position) this.reset();
        while (this.position < index) this.step(++this.position);
        const rgba = new Uint8Array(this.screen.length * 4);
        for (let i = 0; i < this.screen.length; i++) {
            const v = this.screen[i];
            const [r, g, b] = [(v >> 10) & 31, (v >> 5) & 31, v & 31];
            rgba[i * 4] = (r << 3) | (r >> 2);
            rgba[i * 4 + 1] = (g << 3) | (g >> 2);
            rgba[i * 4 + 2] = (b << 3) | (b >> 2);
            rgba[i * 4 + 3] = 255;
        }
        return { rgba };
    }
}

/** Joins the sound chunks into one clip. */
function decodeSound(data: Uint8Array, chunks: Chunk[], rate: number, channels: number, bits: number, version: number): AudioClip | undefined {
    const sound = chunks.filter((c) => c.id === 'SND0' || c.id === 'SND1' || c.id === 'SND2');
    if (!sound.length) return undefined;
    const kind = sound[0].id;
    const b = new Bytes(data);
    let samples: Int16Array | Uint8Array;
    if (kind === 'SND2') {
        // Two samples per byte. In stereo, bytes alternate between the channels.
        const out = new Int16Array(sound.reduce((n, c) => n + (c.end - c.start) * 2, 0));
        const states = Array.from({ length: channels }, () => ({ index: 0, sample: 0 }));
        let w = 0;
        for (const c of sound) {
            const body = data.subarray(c.start, c.end);
            if (channels === 1) {
                w = decodeIma(body, out, states[0], w);
                continue;
            }
            if (version === 3) {
                // Version 3 (TS): each chunk is the left channel's half, then the right's, low nibble first.
                const half = body.length >> 1;
                for (let c = 0; c < 2; c++) {
                    let at = w + c;
                    for (const byte of body.subarray(c * half, (c + 1) * half)) {
                        out[at] = imaSample(states[c], byte & 0x0f);
                        out[at + 2] = imaSample(states[c], byte >> 4);
                        at += 4;
                    }
                }
                w += half * 4;
                continue;
            }
            for (let i = 0; i + 1 < body.length; i += 2, w += 4) {
                out[w] = imaSample(states[0], body[i] & 0x0f);
                out[w + 2] = imaSample(states[0], body[i] >> 4);
                out[w + 1] = imaSample(states[1], body[i + 1] & 0x0f);
                out[w + 3] = imaSample(states[1], body[i + 1] >> 4);
            }
        }
        samples = out.subarray(0, w);
    } else if (kind === 'SND1') {
        // Each chunk: decoded size, compressed size, then the data.
        const out = new Uint8Array(sound.reduce((n, c) => n + b.u16(c.start), 0));
        let w = 0;
        for (const c of sound) w = decodeWestwood(data.subarray(c.start + 4, c.end), out, w, b.u16(c.start));
        samples = out.subarray(0, w);
        bits = 8;
    } else {
        const joined = new Uint8Array(sound.reduce((n, c) => n + c.end - c.start, 0));
        let at = 0;
        for (const c of sound) {
            joined.set(data.subarray(c.start, c.end), at);
            at += c.end - c.start;
        }
        samples = bits === 16 ? new Int16Array(joined.buffer, 0, joined.length >> 1) : joined;
    }
    const seconds = samples.length / channels / rate;
    return { wav: wav(samples, rate, channels), sampleRate: rate, channels, bits: samples instanceof Int16Array ? 16 : 8, seconds };
}

/** The movie's header, by the names in VQAFILE.H. */
function headerFields(r: FieldReader, end: number): void {
    r.u16('Version', 'Version', { note: '1 in Kyrandia 3, 2 in the C&C games and Dune 2000, 3 in Tiberian Sun.' });
    r.bits(
        'Options',
        'Flags',
        2,
        [
            [0, 1, 'Has sound', 'VQAHDF_AUDIO', 'Sound chunks come between the frames.'],
            [1, 1, 'Has a second sound track', 'VQAHDF_ALTAUDIO', 'Another sound track to choose from, in chunks of its own.'],
            [2, 1, 'Drawn over another movie', 'Flags', 'Only some of the picture is its own; the rest is a movie behind it.'],
            [4, 1, 'High color', 'Flags', 'The codebook holds colors of 15 bits, and there’s no palette.'],
        ],
        'What the movie has.'
    );
    r.u16('Frames', 'Frames', { note: 'How many pictures the movie has.' });
    r.u16('Width', 'ImageWidth', { note: 'In pixels.' });
    r.u16('Height', 'ImageHeight', { note: 'In pixels.' });
    r.u8('Block width', 'BlockWidth', { note: 'The picture is a grid of small blocks, each looked up in a list of blocks (the codebook). This is a block’s width, in pixels.' });
    r.u8('Block height', 'BlockHeight', { note: 'A block’s height, in pixels.' });
    r.u8('Frames per second', 'FPS', { note: 'How fast it plays.' });
    r.u8('Frames per codebook', 'Groupsize', { note: 'How many frames use one codebook. The next one comes in that many slices, one with each frame.' });
    r.u16('Single colors', 'Num1Colors', { note: 'How many colors a block can be filled with instead of coming from the codebook. 0 in high-color movies.' });
    r.u16('Blocks in the codebook', 'CBentries', { note: 'The most blocks a codebook here holds.' });
    r.u16('Left', 'Xpos', { note: 'Where the movie goes over the one behind it: how far from the left, in pixels.' });
    r.u16('Top', 'Ypos', { note: 'How far from the top, in pixels.' });
    r.u16('Largest frame', 'MaxFramesize', { show: bytesLabel, note: 'The most room a frame’s list of blocks takes in the file.' });
    r.u16('Samples per second', 'SampleRate', { note: 'The sound’s rate. 0 in some old movies, which play at 22,050.' });
    r.u8('Channels', 'Channels', { note: '1 for mono, 2 for stereo.' });
    r.u8('Bits per sample', 'BitsPerSample', { note: 'How fine the sound is: 8 or 16.' });
    if (end - r.at >= 14) {
        r.u16('Second track: samples per second', 'AltSampleRate', { note: 'The second sound track’s rate. 0 when there’s none.' });
        r.u8('Second track: channels', 'AltChannels', { note: '1 for mono, 2 for stereo.' });
        r.u8('Second track: bits per sample', 'AltBitsPerSample', { note: '8 or 16.' });
        r.u16('Unknown', 'FutureUse', { note: 'Kept for later. High-color movies have 4 here.' });
        r.u32('Largest codebook', 'FutureUse', { show: bytesLabel, note: 'Kept for later. The later movies have the most room a packed codebook takes here.' });
        r.u32('Not used', 'FutureUse', { note: 'Kept for later.' });
    }
    if (end > r.at) r.bytes('Not used', undefined, end - r.at, 'More than the header has.');
}

/** What's in a chunk that isn't made of others. */
function chunkFields(data: Uint8Array, c: Chunk, steps: Budget, highColor: boolean): Field[] {
    const r = new FieldReader(data, c.start - 8);
    const note = CHUNKS[c.id]?.[1] ?? OTHER[1];
    r.fixed('Kind', 'ID', 4, 'Four letters that say what the chunk holds.');
    r.big('Size', 'Size', 4, { show: bytesLabel, note: 'How long the rest is, most significant byte first.' });
    const size = c.end - c.start;
    if (c.id === 'VQHD') headerFields(r, c.end);
    else if (c.id === 'FINF') {
        const list = new Listed('More frames');
        for (let i = 0; i + 4 <= size; i += 4) {
            const v = r.u32At(c.start + i);
            const place = (v & 0x0fffffff) * 2;
            const e = new FieldReader(data, c.start + i);
            e.bits(
                `Frame ${i / 4 + 1}`,
                'VQAFINF_OFFSET',
                4,
                [
                    [0, 28, 'Place', 'VQAFINF_OFFSET', 'Counted in steps of 2 bytes from the start of the file.', (x) => `Byte ${n(x * 2)}`],
                    [29, 1, 'Sync', 'VQAFINF_SYNC', 'Westwood’s mark for a frame to line the sound up with.'],
                    [30, 1, 'New palette', 'VQAFINF_PAL', 'The frame changes the colors.'],
                    [31, 1, 'Key frame', 'VQAFINF_KEY', 'The frame doesn’t need the ones before it.'],
                ],
                'Where the frame starts, with its sound, and what’s special about it.',
                () => `Byte ${n(place)}${v & 0x40000000 ? ', new palette' : ''}`
            );
            list.add(e.fields[0], () => e.fields[0].children ?? []);
        }
        r.fields.push(...list.fields);
        r.at += size & ~3;
        if (size & 3) r.bytes('Left over', undefined, size & 3, 'Less than a whole entry.');
    } else if (c.id === 'CINH' && size >= 8) {
        r.u16('Codebooks', undefined, { note: 'How many codebooks the movie has, and so how many entries are in the list after this.' });
        r.u16('Shortest stretch', undefined, {
            show: (v) => plural(v, 'frame'),
            note: 'The fewest frames any codebook is used for before the next one comes, or the movie ends.',
        });
        r.u32('Not used', undefined, { note: '0 in every movie seen.' });
        if (c.end > r.at) r.bytes('Left over', undefined, c.end - r.at, 'More than this header has.');
    } else if (c.id === 'PINH' && size >= 6) {
        r.u16('Palettes', undefined, { note: 'How many palettes the movie has, and so how many entries are in the list after this.' });
        r.u32('Not used', undefined, { note: '0 in every movie seen.' });
        if (c.end > r.at) r.bytes('Left over', undefined, c.end - r.at, 'More than this header has.');
    } else if (c.id === 'PIND' && size) {
        const list = new Listed('More palettes');
        const note = 'The first frame drawn with these colors, until the next palette comes. The file counts frames from 0, so it’s one less there.';
        const whole = size - (size % PALETTE_ENTRY);
        for (let i = 0; i < whole; i += PALETTE_ENTRY) {
            const frame = r.u16At(c.start + i);
            list.add(field(`Palette ${n(i / PALETTE_ENTRY + 1)}`, c.start + i, PALETTE_ENTRY, `From frame ${n(frame + 1)}`, note, undefined, frame), () => []);
        }
        r.fields.push(...list.fields);
        r.at += whole;
        if (size > whole) r.bytes('Left over', undefined, size - whole, 'Less than a whole entry.');
    } else if (c.id === 'CIND' && size) {
        const list = new Listed('More codebooks');
        const whole = size - (size % CODEBOOK_ENTRY);
        for (let i = 0; i < whole; i += CODEBOOK_ENTRY) {
            const at = c.start + i;
            const [frame, packed] = [r.u16At(at), r.u32At(at + 2)];
            const about = 'A new set of blocks to build frames from, used until the next one comes.';
            list.add(field(`Codebook ${n(i / CODEBOOK_ENTRY + 1)}`, at, CODEBOOK_ENTRY, `From frame ${n(frame + 1)}, ${bytesLabel(packed)}`, about), () => {
                const e = new FieldReader(data, at);
                e.u16('First frame', undefined, { show: (v) => `Frame ${n(v + 1)}`, note: 'The first frame that uses it. The file counts frames from 0, so it’s one less there.' });
                e.u32('Packed size', undefined, { show: bytesLabel, note: 'How long the codebook is in the file, without the 8 bytes its chunk starts with.' });
                return e.fields;
            });
        }
        r.fields.push(...list.fields);
        r.at += whole;
        if (size > whole) r.bytes('Left over', undefined, size - whole, 'Less than a whole entry.');
    } else if (c.id === 'CPL0' && size >= 3) {
        const colors = Math.min(256, Math.floor(size / 3));
        r.push(paletteField(data, r.at, colors, 'Colors', undefined, 'Each color of the palette, from 0.'));
        r.at += colors * 3;
        if (c.end > r.at) r.bytes('Left over', undefined, c.end - r.at, 'More than the palette’s 256 colors.');
    } else if (c.id === 'SND1' && size >= 4) {
        r.u16('Unpacked size', undefined, { show: bytesLabel, note: 'How long this stretch of sound is once unpacked.' });
        r.u16('Packed size', undefined, { show: bytesLabel, note: 'How long it is here.' });
        const [unpacked, at] = [r.u16At(c.start), r.at];
        r.bytes('Sound', undefined, c.end - at, note);
        if (c.end > at && c.end - at !== unpacked) r.fields.at(-1)!.children = stepFields(data, at, c.end, unpacked, steps, adpcmSteps);
    } else {
        r.bytes('Contents', undefined, size, note);
        // A slice of a codebook only unpacks with the others, so it's left whole.
        const read = c.id === 'CBPZ' ? null : c.id.endsWith('Z') && c.id in CHUNKS ? lcwSteps : c.id === 'VPTR' && highColor ? blockSteps : null;
        if (read && size) r.fields.at(-1)!.children = stepFields(data, c.start, c.end, 1 << 20, steps, read);
    }
    return r.fields;
}

const padding = (at: number) => field('Padding', at, 1, '1 byte', 'Brings the next chunk to an even place.');

const parser: FormatParser = {
    parse(data) {
        const b = new Bytes(data);
        const be = (at: number) => (at + 4 <= data.length ? b.view.getUint32(at, false) : 0);

        const warnings: string[] = [];
        // Every chunk, for decoding; the structure tree lists the first MAX_LISTED.
        const top: Chunk[] = [];
        const frameChunks: Chunk[][] = [];
        const steps = stepBudget();
        const listed = new Listed('More chunks', undefined, { fields: MOST_FIELDS, files: MAX_LISTED, steps });
        /** Whether the header, which comes first, says it's in high color: Dune 2000's are version 2, Tiberian Sun's version 3. */
        let highColor = false;
        let ahead: Chunk[] = [];
        let end = Math.min(12, data.length);
        for (let at = 12; at + 8 <= data.length;) {
            const id = b.ascii(at, 4);
            const size = be(at + 4);
            const chunk: Chunk = { id, start: at + 8, end: Math.min(at + 8 + size, data.length) };
            top.push(chunk);
            if (id === 'VQHD') highColor = [2, 3].includes(b.u16(at + 8)) && (b.u16(at + 10) & 0x10) !== 0;
            const [plain, note] = CHUNKS[id] ?? OTHER;
            // The byte that brings an odd-sized chunk to an even place is shown as its last.
            const odd = size & 1 && chunk.end < data.length ? 1 : 0;
            const whole = field(plain, at, chunk.end + odd - at, bytesLabel(size), note, id);
            // PINF and CINF hold a header (PINH, CINH) and data (PIND, CIND), as chunks inside them.
            const nested = (id === 'PINF' || id === 'CINF') && b.ascii(at + 8, 4) === `${id.slice(0, 3)}H`;
            if (CONTAINERS.has(id) || nested) {
                const subs: Chunk[] = [];
                for (let s = at + 8; s + 8 <= chunk.end;) {
                    const ssize = be(s + 4);
                    subs.push({ id: b.ascii(s, 4), start: s + 8, end: Math.min(s + 8 + ssize, chunk.end) });
                    s += 8 + ssize + (ssize & 1);
                }
                if (nested) {
                    const [what, entry] = id === 'CINF' ? ['codebook', CODEBOOK_ENTRY] : ['palette', PALETTE_ENTRY];
                    const [header, list] = ['H', 'D'].map((part) => subs.find((c) => c.id === id.slice(0, 3) + part));
                    if (header && list && header.end - header.start >= 2) {
                        const [says, listed] = [b.u16(header.start), Math.floor((list.end - list.start) / entry)];
                        if (says !== listed)
                            warnings.push(`The ${what} information says the movie has ${plural(says, what)}, but lists ${n(listed)}: a player that trusts the count would read the wrong ones.`);
                    }
                }
                // A VQFL's changes apply ahead of the next frame.
                if (id === 'VQFR') {
                    frameChunks.push([...ahead, ...subs]);
                    whole.name = `Frame ${n(frameChunks.length)}`;
                    ahead = [];
                } else if (!nested)
                    append(
                        ahead,
                        subs.filter((c) => !c.id.startsWith('VPT'))
                    );
                listed.add(whole, () => {
                    const r = new FieldReader(data, at);
                    r.fixed('Kind', 'ID', 4, 'Four letters that say what the chunk holds.');
                    r.big('Size', 'Size', 4, { show: bytesLabel, note: 'How long the chunks inside are, most significant byte first.' });
                    for (const c of subs) {
                        const pad = (c.end - c.start) & 1 && c.end < chunk.end ? 1 : 0;
                        const [name, about] = CHUNKS[c.id] ?? OTHER;
                        const children = chunkFields(data, c, steps, highColor);
                        if (pad) children.push(padding(c.end));
                        r.push({ ...field(name, c.start - 8, c.end + pad - c.start + 8, bytesLabel(c.end - c.start), about, c.id), children });
                        r.at = c.end + pad;
                    }
                    if (r.at < chunk.end) r.bytes('Left over', undefined, chunk.end - r.at, 'Too short to be a chunk.');
                    if (odd) r.push(padding(chunk.end));
                    return r.fields;
                });
            } else listed.add(whole, () => [...chunkFields(data, chunk, steps, highColor), ...(odd ? [padding(chunk.end)] : [])]);
            end = chunk.end + odd;
            at += 8 + size + (size & 1);
        }

        const vqhd = top.find((c) => c.id === 'VQHD');
        const h = vqhd ? vqhd.start : -1;
        const header: Header = {
            version: h >= 0 ? b.u16(h) : 0,
            frames: h >= 0 ? b.u16(h + 4) : 0,
            width: h >= 0 ? b.u16(h + 6) : 0,
            height: h >= 0 ? b.u16(h + 8) : 0,
            blockWidth: h >= 0 ? b.u8(h + 10) : 0,
            blockHeight: h >= 0 ? b.u8(h + 11) : 0,
            interval: h >= 0 ? b.u8(h + 13) : 0,
        };
        const fps = h >= 0 ? b.u8(h + 12) : 0;
        const rate = (h >= 0 && b.u16(h + 24)) || 22050;
        const channels = h >= 0 && b.u8(h + 26) === 2 ? 2 : 1;
        const bits = h >= 0 && b.u8(h + 27) === 8 ? 8 : 16;
        const fits = header.width > 0 && header.blockWidth > 0 && header.blockHeight > 0 && header.width % header.blockWidth === 0 && header.height % header.blockHeight === 0;
        const drawable = fits && ((header.version === 2 && [2, 4].includes(header.blockHeight)) || highColor);
        if (!drawable) warnings.push(`Version ${header.version} movies${header.version === 3 ? ' in 256 colors' : ''} aren't decoded yet; the chunks are still listed.`);
        // What the frames are drawn from: block commands in high color, block pointers in 256 colors.
        const drawnFrom = highColor ? ['VPRZ', 'VPTR'] : ['VPTZ', 'VPT0', 'VPTR'];
        if (drawable && frameChunks.length && !frameChunks.some((f) => f.some((c) => drawnFrom.includes(c.id)))) {
            const found = [...new Set(frameChunks.flat().map((c) => c.id))].join(', ') || 'none';
            warnings.push(
                `None of the ${frameChunks.length.toLocaleString('en-US')} frames has the ${drawnFrom.join(' or ')} chunk a ${highColor ? 'high-color' : '256-color'} movie is drawn from (they hold ${found}), so there's no picture to show.`
            );
        }

        let sound: AudioClip | undefined;
        try {
            sound = decodeSound(data, top, rate, channels, bits, header.version);
        } catch (e) {
            warnings.push(`The sound couldn't be decoded: ${e instanceof Error ? e.message : e}`);
        }
        const decoder = !drawable ? null : highColor ? new HighColorDecoder(data, header, frameChunks) : new Decoder(data, header, frameChunks);

        const form = new FieldReader(data, 0);
        form.group(
            'File header',
            'FORM',
            () => {
                form.fixed('Signature', 'ID', 4, 'FORM: an IFF file, made of chunks that each say what they hold and how long they are.');
                form.big('Size', 'Size', 4, { show: bytesLabel, note: 'How much comes after these 8 bytes, most significant byte first.' });
                form.fixed('Kind of file', 'Type', 4, 'WVQA: one of Westwood’s movies.');
            },
            'What kind of file it is.'
        );
        return {
            title: 'Video (VQA)',
            summary: [
                ['Size', `${header.width} × ${header.height}`],
                ['Frames', `${frameChunks.length}${fps ? `, ${(frameChunks.length / fps).toFixed(1)} s at ${fps} fps` : ''}`],
                ['Blocks', `${header.blockWidth} × ${header.blockHeight}${highColor ? ', high color (15-bit)' : `, a new codebook every ${header.interval} frames`}`],
                ['Sound', sound ? `${sound.sampleRate} Hz, ${sound.channels === 2 ? 'stereo' : 'mono'}, ${top.find((c) => c.id.startsWith('SND'))?.id}` : 'None'],
            ],
            fields: [...form.fields, ...listed.fields, ...(end < data.length ? [field('Left over', end, data.length - end, bytesLabel(data.length - end), 'Too short to be a chunk.')] : [])],
            preview: decoder
                ? { kind: 'video', width: header.width, height: header.height, frameCount: frameChunks.length, fps: fps || 15, frame: (i) => decoder.frame(i), audio: sound }
                : sound && { kind: 'audio', ...sound },
            warnings,
        };
    },
};

export default parser;
