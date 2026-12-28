import { Bytes, bytesLabel, field } from '../../core/bytes';
import type { Field, FormatParser, Preview } from '../../core/types';
import { checkPixels, TooBig } from '../../core/limits';
import { lzwSteps } from '../../core/lzw-steps';
import { stepBudget, stepFields } from '../../core/steps';
import { append } from '../../core/math';

/**
 * GIF (87a and 89a): a screen size and an optional global color table, then
 * blocks until the trailer (3B). An image is a descriptor, an optional local
 * color table and LZW-compressed pixels in sub-blocks of up to 255 bytes; an
 * extension (21) before it can give the frame's delay, transparent color and
 * what to do with it before the next frame. Other extensions hold comments,
 * the loop count (NETSCAPE2.0) and the like.
 *
 * Frames are drawn as browsers draw them: on a transparent screen (the
 * background color is ignored), with a delay under 2 hundredths of a second
 * taken as 10.
 *
 * The format is the GIF89a specification's (CompuServe, 1990:
 * https://www.w3.org/Graphics/GIF/spec-gif89a.txt). The looping extension
 * (NETSCAPE2.0) is Netscape's, which the specification doesn't cover, as
 * "What's In A GIF"
 * (https://giflib.sourceforge.net/whatsinagif/bits_and_bytes.html) and
 * Vurdalakov's notes
 * (http://www.vurdalakov.net/misc/gif/netscape-looping-application-extension)
 * describe it. Frames are timed as browsers time them, which Nullsleep's study
 * of browsers (2012:
 * https://www.tumblr.com/nullsleep/16524517190/animated-gif-minimum-frame-delay-browser)
 * and Mozilla's bug 125137
 * (https://bugzilla.mozilla.org/show_bug.cgi?id=125137) give. Disposal 2
 * restores the background color in the specification; it clears to transparent
 * here, as browsers do. Decoded frames were compared with ImageMagick's.
 */

/** At most this many frames are listed in the fields. */
const MAX_FRAME_FIELDS = 2000;
/** At most this many of a block's sub-blocks are listed one by one, and this many in all. */
const SUB_BLOCKS_LISTED = 64;
const SUB_BLOCK_FIELDS = 20_000;
/** The most characters of a comment or text shown as its value. */
const SHOWN = 20_000;

/** Applications' extensions by identifier and code: a name, and what the data is. */
const APPLICATIONS: Record<string, [string, string]> = {
    'NETSCAPE2.0': ['Looping', 'Netscape’s extension, which every browser follows: how many times an animation plays.'],
    'ANIMEXTS1.0': ['Looping', 'The same as Netscape’s looping extension, under another name.'],
    'XMP DataXMP': ['XMP metadata', 'Adobe’s XMP metadata, as XML. Its sub-blocks are the text itself, ended by a run of bytes that undoes the sizes.'],
    ICCRGBG1012: ['ICC profile', 'An ICC color profile, which says exactly what the colors mean.'],
    MGK8BIM0000: ['Photoshop resources (ImageMagick)', 'Photoshop’s image resources, as ImageMagick keeps them.'],
    MGKIPTC0000: ['IPTC metadata (ImageMagick)', 'IPTC metadata (captions, keywords, credits), as ImageMagick keeps it.'],
};
/** Drawn frames kept for going back in an animation, at most. */
const CACHE_BYTES = 128 * 1024 * 1024;

const DISPOSAL = ['Not given (leave it)', 'Leave it', 'Clear to transparent', 'Put back what was under it'];

const n = (v: number) => v.toLocaleString('en-US');
/** A count and its noun, plural unless it's 1. */
const plural = (v: number, noun: string) => `${n(v)} ${noun}${v === 1 ? '' : 's'}`;
const clipped = (text: string) => (text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text);

interface Frame {
    left: number;
    top: number;
    width: number;
    height: number;
    interlaced: boolean;
    /** 8-bit RGB. */
    colors: Uint8Array;
    transparent: number | null;
    disposal: number;
    /** Hundredths of a second, as stored. */
    delay: number;
    minCodeSize: number;
    data: Uint8Array;
}

/** Decodes GIF LZW into `out`, stopping once it's full. Returns how many pixels it wrote and whether the codes were sound. */
export function lzw(data: Uint8Array, minCodeSize: number, out: Uint8Array): { written: number; error: string | null } {
    const clear = 1 << minCodeSize;
    const end = clear + 1;
    const prefix = new Uint16Array(4096);
    const suffix = new Uint8Array(4096);
    const first = new Uint8Array(4096);
    const stack = new Uint8Array(4097);
    for (let i = 0; i < clear; i++) {
        suffix[i] = i;
        first[i] = i;
    }

    let size = minCodeSize + 1;
    let next = end + 1;
    let previous = -1;
    let bits = 0;
    let buffer = 0;
    let at = 0;
    let written = 0;
    while (written < out.length) {
        while (bits < size) {
            if (at >= data.length) return { written, error: written ? 'The pixel data ends early.' : 'There is no pixel data.' };
            buffer |= data[at++] << bits;
            bits += 8;
        }
        const code = buffer & ((1 << size) - 1);
        buffer >>>= size;
        bits -= size;

        if (code === clear) {
            size = minCodeSize + 1;
            next = end + 1;
            previous = -1;
            continue;
        }
        if (code === end) return { written, error: null };
        if (previous === -1) {
            if (code > clear) return { written, error: `Code ${code} comes before any string it could refer to.` };
            out[written++] = code;
            previous = code;
            continue;
        }
        if (code > next) return { written, error: `Code ${code} is past the table (${next}).` };

        // Unwind the string backwards onto the stack; a code not yet in the table is the previous string plus its first character.
        let depth = 0;
        let c = code;
        if (code === next) {
            stack[depth++] = first[previous];
            c = previous;
        }
        while (c > end) {
            stack[depth++] = suffix[c];
            c = prefix[c];
        }
        stack[depth++] = c;
        while (depth > 0 && written < out.length) out[written++] = stack[--depth];

        if (next < 4096) {
            prefix[next] = previous;
            suffix[next] = c;
            first[next] = first[previous];
            next++;
            if (next === 1 << size && size < 12) size++;
        }
        previous = code;
    }
    return { written, error: null };
}

/** Rows in the order an interlaced image stores them: every 8th from 0, every 8th from 4, every 4th from 2, every 2nd from 1. */
function interlacedRows(height: number): number[] {
    const rows: number[] = [];
    for (const [start, step] of [
        [0, 8],
        [4, 8],
        [2, 4],
        [1, 2],
    ])
        for (let y = start; y < height; y += step) rows.push(y);
    return rows;
}

/** Hundredths of a second a frame shows for, as browsers time it. */
const shownFor = (delay: number) => (delay < 2 ? 10 : delay);

function gcd(a: number, b: number): number {
    while (b) [a, b] = [b, a % b];
    return a;
}

/** The most pixels drawn to check every frame as the file opens; past it, frames are only drawn as they're shown. */
const PREDECODE_PIXELS = 1 << 28;

/** Draws frames one after another onto the screen, as the disposals say. */
class Screen {
    private readonly rgba: Uint8Array;
    private drawn = -1;
    /** What was under the last frame, when it's to be put back. */
    private saved: Uint8Array | null = null;
    private readonly cache = new Map<number, Uint8Array>();
    private cached = 0;
    outOfRange = 0;
    damaged: string[] = [];

    constructor(
        private readonly width: number,
        private readonly height: number,
        private readonly frames: Frame[]
    ) {
        this.rgba = new Uint8Array(width * height * 4);
    }

    frame(index: number): Uint8Array {
        const hit = this.cache.get(index);
        if (hit) return hit;
        if (index <= this.drawn) {
            this.rgba.fill(0);
            this.drawn = -1;
            this.saved = null;
        }
        while (this.drawn < index) this.step();
        const copy = this.rgba.slice();
        if (this.cached + copy.length <= CACHE_BYTES) {
            this.cache.set(index, copy);
            this.cached += copy.length;
        }
        return copy;
    }

    private step(): void {
        // First undo the last frame, if its disposal says to.
        const last = this.frames[this.drawn];
        if (last && last.disposal === 2) this.fill(last, null);
        else if (last && last.disposal === 3 && this.saved) this.fill(last, this.saved);

        const f = this.frames[++this.drawn];
        this.saved = f.disposal === 3 ? this.rgba.slice() : null;
        const pixels = new Uint8Array(f.width * f.height);
        const { written, error } = lzw(f.data, f.minCodeSize, pixels);
        if (error || written < pixels.length) this.damaged.push(`Frame ${this.drawn + 1}: ${error ?? 'the pixel data ends early'} (${written} of ${pixels.length} pixels).`);
        const rows = f.interlaced ? interlacedRows(f.height) : null;
        const colorCount = f.colors.length / 3;
        for (let r = 0; r < f.height; r++) {
            const y = f.top + (rows ? rows[r] : r);
            if (y >= this.height) continue;
            for (let x = 0; x < f.width; x++) {
                const sx = f.left + x;
                const i = r * f.width + x;
                if (sx >= this.width || i >= written) continue;
                const index = pixels[i];
                if (index === f.transparent) continue;
                const o = (y * this.width + sx) * 4;
                if (index >= colorCount) {
                    // No such color: drawn black, as most decoders do.
                    this.outOfRange++;
                    this.rgba.set([0, 0, 0, 255], o);
                    continue;
                }
                this.rgba[o] = f.colors[index * 3];
                this.rgba[o + 1] = f.colors[index * 3 + 1];
                this.rgba[o + 2] = f.colors[index * 3 + 2];
                this.rgba[o + 3] = 255;
            }
        }
    }

    /** Clears a frame's rectangle, or puts back what was there. */
    private fill(f: Frame, from: Uint8Array | null): void {
        for (let y = f.top; y < Math.min(f.top + f.height, this.height); y++) {
            const start = (y * this.width + f.left) * 4;
            const end = (y * this.width + Math.min(f.left + f.width, this.width)) * 4;
            if (from) this.rgba.set(from.subarray(start, end), start);
            else this.rgba.fill(0, start, end);
        }
    }
}

const parser: FormatParser = {
    parse(data) {
        const b = new Bytes(data);
        const version = b.ascii(0, 6);
        const warnings: string[] = [];
        const [width, height, packed, background, aspect] = [b.u16(6), b.u16(8), b.u8(10), b.u8(11), b.u8(12)];
        const hasGlobal = (packed & 0x80) !== 0;
        const globalSize = hasGlobal ? 3 << ((packed & 7) + 1) : 0;
        const globalColors = data.subarray(13, 13 + globalSize);

        const f = field;
        /** One of a packed byte's fields: its bits, as stored, are its raw value. */
        const bits = (at: number, name: string, high: number, low: number, value: string | number, note: string, term: string): Field =>
            f(name, at, 1, value, note, term, ((data[at] >> low) & ((1 << (high - low + 1)) - 1)).toString(2).padStart(high - low + 1, '0'));
        const byteHex = (v: number) => `0x${v.toString(16).toUpperCase().padStart(2, '0')}`;

        const colorTable = (at: number, count: number, global: boolean): Field => ({
            name: global ? 'Global color table' : 'Local color table',
            offset: at,
            length: count * 3,
            value: plural(count, 'color'),
            note: global
                ? 'The colors any frame without a table of its own draws with: each pixel is a color’s number in this list, counting from 0.'
                : 'The colors this frame draws with, instead of the global table’s: each pixel is a color’s number in this list, counting from 0.',
            term: global ? 'Global Color Table' : 'Local Color Table',
            children: Array.from({ length: count }, (_, i) => {
                const [r, g, bl] = [data[at + i * 3] ?? 0, data[at + i * 3 + 1] ?? 0, data[at + i * 3 + 2] ?? 0];
                return f(
                    `Color ${i}`,
                    at + i * 3,
                    3,
                    `#${[r, g, bl].map((v) => v.toString(16).toUpperCase().padStart(2, '0')).join('')} (red ${r}, green ${g}, blue ${bl})`,
                    `Pixels whose color number is ${i} are drawn in this color. It's three bytes: red, green and blue, each from 0 to 255.`,
                    undefined,
                    `${r} ${g} ${bl}`
                );
            }),
        });

        const fields: Field[] = [
            {
                name: 'Header',
                offset: 0,
                length: 6,
                value: version,
                note: 'Says the file is a GIF, and which version of the format it follows.',
                term: 'Header',
                children: [
                    f('Signature', 0, 3, 'GIF', 'The three letters every GIF starts with.', 'Signature'),
                    f(
                        'Version',
                        3,
                        3,
                        version.slice(3),
                        '87a is the format of 1987. 89a, of 1989, added the extensions: a frame’s delay and transparent color, comments, text and applications’ own data.',
                        'Version'
                    ),
                ],
            },
            {
                name: 'Logical screen',
                offset: 6,
                length: 7,
                value: `${width} × ${height}`,
                note: 'The area every frame is drawn on, and the global color table, if there is one.',
                term: 'Logical Screen Descriptor',
                children: [
                    f('Width', 6, 2, plural(width, 'pixel'), 'How wide the screen the frames are drawn on is.', 'Logical Screen Width', width),
                    f('Height', 8, 2, plural(height, 'pixel'), 'How high the screen is.', 'Logical Screen Height', height),
                    {
                        name: 'Flags',
                        offset: 10,
                        length: 1,
                        value: byteHex(packed),
                        note: 'Four fields packed into one byte.',
                        term: '<Packed Fields>',
                        raw: packed.toString(2).padStart(8, '0'),
                        children: [
                            bits(10, 'Global color table', 7, 7, hasGlobal ? 'Yes' : 'No', 'Whether a global color table follows this descriptor.', 'Global Color Table Flag'),
                            bits(
                                10,
                                'Color resolution',
                                6,
                                4,
                                `${((packed >> 4) & 7) + 1} bits per color`,
                                'How many bits of red, green and blue the original picture had, less 1. It says nothing about how the file is drawn.',
                                'Color Resolution'
                            ),
                            bits(10, 'Sorted', 3, 3, packed & 8 ? 'Yes, the most used first' : 'No', 'Whether the global color table is sorted with the most important colors first.', 'Sort Flag'),
                            bits(
                                10,
                                'Global color table size',
                                2,
                                0,
                                plural(2 << (packed & 7), 'color'),
                                'How many colors the global table holds: 2 to the power of this field plus 1. It’s given even when there’s no table.',
                                'Size of Global Color Table'
                            ),
                        ],
                    },
                    f(
                        'Background color',
                        11,
                        1,
                        hasGlobal ? `Color ${background}` : `${background} (no global table)`,
                        'The global color table’s color for the screen where no frame covers it. Browsers ignore it and show what’s behind the picture.',
                        'Background Color Index',
                        background
                    ),
                    f(
                        'Pixel aspect ratio',
                        12,
                        1,
                        aspect ? `${((aspect + 15) / 64).toFixed(3)} (width to height)` : '0 (not given: square)',
                        'How wide a pixel is next to how high: (this + 15) / 64. 0 says nothing about it.',
                        'Pixel Aspect Ratio',
                        aspect
                    ),
                ],
            },
        ];
        if (hasGlobal) fields.push(colorTable(13, Math.min(globalSize, Math.max(0, data.length - 13)) / 3, true));

        const frames: Frame[] = [];
        const blockFields: Field[] = [];
        const comments: string[] = [];
        let loops: number | null = null;
        let pending: Pick<Frame, 'transparent' | 'disposal' | 'delay'> | null = null;
        let at = 13 + globalSize;
        let ended = false;
        let images = 0;
        let subBlockBudget = SUB_BLOCK_FIELDS;
        const steps = stepBudget();

        /** Sub-blocks from `start`: their bytes joined, and where they end (after the 0 that closes them). */
        const subBlocks = (start: number): { bytes: Uint8Array; end: number; count: number; complete: boolean } => {
            const parts: Uint8Array[] = [];
            let p = start;
            let count = 0;
            while (p < data.length) {
                const size = data[p];
                if (size === 0) return { bytes: join(parts), end: p + 1, count, complete: true };
                if (p + 1 + size > data.length) {
                    // Cut short: keep what there is, so as much as possible still draws.
                    parts.push(data.subarray(p + 1));
                    count++;
                    break;
                }
                parts.push(data.subarray(p + 1, p + 1 + size));
                p += 1 + size;
                count++;
            }
            return { bytes: join(parts), end: data.length, count, complete: false };
        };

        /** The sub-blocks from `start` to `end` as fields, each its size and its bytes, and the terminator after them. */
        const subBlockFields = (start: number, end: number, what: string, codes: Field[] = []): Field[] => {
            // Where the sub-block's bytes are in all of them joined, which is where the codes are placed.
            let joined = 0;
            let c = 0;
            const out: Field[] = [];
            let p = start;
            let k = 0;
            let rest: number | null = null;
            const more = (to: number) => {
                if (rest !== null && to > rest) out.push(f('More sub-blocks', rest, to - rest, plural(k - SUB_BLOCKS_LISTED, 'sub-block'), 'Not listed one by one.'));
            };
            while (p < end) {
                const size = data[p];
                if (size === 0) {
                    more(p);
                    out.push(f('Block terminator', p, 1, '0x00', 'A sub-block of no bytes, which ends the block.', 'Block Terminator', 0));
                    return out;
                }
                const length = Math.min(1 + size, end - p);
                if (rest === null && (k >= SUB_BLOCKS_LISTED || subBlockBudget <= 0)) rest = p;
                if (rest === null) {
                    subBlockBudget--;
                    const values = f('Data', p + 1, length - 1, bytesLabel(length - 1), undefined, 'Data Values');
                    const inside: Field[] = [];
                    const to = joined + length - 1;
                    while (c < codes.length && codes[c].offset < to) {
                        const code = codes[c];
                        const [a, z] = [Math.max(code.offset, joined), Math.min(code.offset + code.length, to)];
                        // Sub-blocks cut the codes wherever they fall, so one can start in one and end in the next.
                        const whole = z - a === code.length;
                        // One that's nothing but what isn't broken down says so by its size alone.
                        if (z > a && !(code.name === 'Not broken down' && a === joined))
                            inside.push({ ...code, name: whole ? code.name : `${code.name} (part)`, offset: p + 1 + a - joined, length: z - a });
                        if (code.offset + code.length > to) break;
                        c++;
                    }
                    joined = to;
                    out.push({
                        name: `Sub-block ${k + 1}`,
                        offset: p,
                        length,
                        value: bytesLabel(length - 1),
                        note: `Part of ${what}: a byte giving the size, then up to 255 bytes.`,
                        term: 'Data Sub-block',
                        children: [
                            f('Size', p, 1, bytesLabel(size), 'How many bytes follow in this sub-block, 1 to 255.', 'Block Size', size),
                            inside.length ? { ...values, children: inside } : values,
                        ],
                    });
                }
                k++;
                p += 1 + size;
            }
            more(end);
            return out;
        };

        /** The first two bytes of every extension. */
        const introducer = (start: number, label: string, term: string): Field[] => [
            f('Introducer', start, 1, '0x21', 'Says an extension starts here.', 'Extension Introducer', '0x21'),
            f('Label', start + 1, 1, byteHex(data[start + 1]), `Says which extension it is: ${label}.`, term, byteHex(data[start + 1])),
        ];

        while (at < data.length) {
            const kind = data[at];
            const list = blockFields.length < MAX_FRAME_FIELDS * 2;
            if (kind === 0x3b) {
                if (list) blockFields.push(f('Trailer', at, 1, '0x3B', 'Marks the end of the GIF.', 'Trailer', '0x3B'));
                at++;
                ended = true;
                break;
            }
            if (kind === 0x21) {
                const label = data[at + 1];
                const start = at;
                const body = subBlocks(at + 2);
                if (!body.complete) warnings.push(`The extension at byte ${n(start)} runs past the end of the file.`);
                at = body.end;
                const bytes = body.bytes;
                const size = data[start + 2];
                if (label === 0xf9 && size === 4 && bytes.length >= 4) {
                    const flags = bytes[0];
                    const delay = bytes[1] | (bytes[2] << 8);
                    const disposal = (flags >> 2) & 7;
                    if (disposal > 3) warnings.push(`The graphic control extension at byte ${n(start)} gives a disposal method of ${disposal}, which the spec leaves undefined: it's taken as 0.`);
                    pending = { transparent: flags & 1 ? bytes[3] : null, disposal: disposal > 3 ? 0 : disposal, delay };
                    const p = start + 3;
                    if (list)
                        blockFields.push({
                            name: 'Graphic control',
                            offset: start,
                            length: at - start,
                            value: `${(delay / 100).toLocaleString('en-US')} s${flags & 1 ? `, color ${bytes[3]} transparent` : ''}`,
                            note: 'How the next frame is shown: for how long, which of its colors is see-through, and what becomes of it before the frame after.',
                            term: 'Graphic Control Extension',
                            children: [
                                ...introducer(start, 'graphic control', 'Graphic Control Label'),
                                f('Size', start + 2, 1, bytesLabel(size), 'How many bytes of fields follow: always 4.', 'Block Size', size),
                                {
                                    name: 'Flags',
                                    offset: p,
                                    length: 1,
                                    value: byteHex(flags),
                                    note: 'Three fields packed into one byte, after 3 reserved bits.',
                                    term: '<Packed Fields>',
                                    raw: flags.toString(2).padStart(8, '0'),
                                    children: [
                                        bits(p, 'Reserved', 7, 5, (flags >> 5) & 7, 'Always 0.', 'Reserved'),
                                        bits(
                                            p,
                                            'Disposal',
                                            4,
                                            2,
                                            DISPOSAL[disposal] ?? 'Not defined (taken as 0)',
                                            'What to do with the frame once its time is up, before drawing the next: 0 or 1 leave it, 2 restores the background color under it (browsers clear it to transparent), and 3 puts back what was there before.',
                                            'Disposal Method'
                                        ),
                                        bits(p, 'Wait for input', 1, 1, flags & 2 ? 'Yes' : 'No', 'Whether to wait for a key or click before going on. Browsers ignore it.', 'User Input Flag'),
                                        bits(p, 'Transparent color', 0, 0, flags & 1 ? 'Yes' : 'No', 'Whether the frame has a color that’s see-through.', 'Transparent Color Flag'),
                                    ],
                                },
                                f(
                                    'Delay',
                                    p + 1,
                                    2,
                                    `${(delay / 100).toLocaleString('en-US')} seconds`,
                                    'How long to show the frame before the next, in hundredths of a second. Browsers show a delay under 2 as 10.',
                                    'Delay Time',
                                    delay
                                ),
                                f(
                                    'Transparent color',
                                    p + 3,
                                    1,
                                    flags & 1 ? `Color ${bytes[3]}` : `${bytes[3]} (not used: the flag is off)`,
                                    'The color number that’s see-through: pixels of it leave what’s under them.',
                                    'Transparent Color Index',
                                    bytes[3]
                                ),
                                ...subBlockFields(p + 4, at, 'the extension'),
                            ],
                        });
                } else if (label === 0xfe) {
                    const text = new TextDecoder('latin1').decode(bytes);
                    comments.push(text);
                    if (list)
                        blockFields.push({
                            name: 'Comment',
                            offset: start,
                            length: at - start,
                            value: clipped(text),
                            note: 'Text about the picture, which isn’t drawn: who made it, how, or anything else. It should be 7-bit ASCII.',
                            term: 'Comment Extension',
                            children: [...introducer(start, 'a comment', 'Comment Label'), ...subBlockFields(start + 2, at, 'the comment')],
                        });
                } else if (label === 0x01 && size === 12 && bytes.length >= 12) {
                    const p = start + 3;
                    const u16 = (o: number) => b.u16(p + o);
                    if (list)
                        blockFields.push({
                            name: 'Plain text',
                            offset: start,
                            length: at - start,
                            value: clipped(new TextDecoder('latin1').decode(bytes.subarray(12))),
                            note: 'Text to draw over the picture in a grid of character cells. Browsers ignore it.',
                            term: 'Plain Text Extension',
                            children: [
                                ...introducer(start, 'plain text', 'Plain Text Label'),
                                f('Size', start + 2, 1, bytesLabel(size), 'How many bytes of fields follow: always 12.', 'Block Size', size),
                                f('Grid left', p, 2, u16(0), 'Where the text grid starts, from the screen’s left edge, in pixels.', 'Text Grid Left Position'),
                                f('Grid top', p + 2, 2, u16(2), 'Where the text grid starts, from the screen’s top edge.', 'Text Grid Top Position'),
                                f('Grid width', p + 4, 2, u16(4), 'How wide the text grid is, in pixels.', 'Text Grid Width'),
                                f('Grid height', p + 6, 2, u16(6), 'How high the text grid is.', 'Text Grid Height'),
                                f('Cell width', p + 8, 1, data[p + 8], 'How wide each character’s cell is, in pixels.', 'Character Cell Width'),
                                f('Cell height', p + 9, 1, data[p + 9], 'How high each character’s cell is.', 'Character Cell Height'),
                                f('Text color', p + 10, 1, `Color ${data[p + 10]}`, 'The global color table’s color the letters are drawn in.', 'Text Foreground Color Index', data[p + 10]),
                                f('Background', p + 11, 1, `Color ${data[p + 11]}`, 'The global color table’s color behind the letters.', 'Text Background Color Index', data[p + 11]),
                                ...subBlockFields(p + 12, at, 'the text'),
                            ],
                        });
                } else if (label === 0xff && size === 11 && bytes.length >= 11) {
                    const id = new TextDecoder('latin1').decode(data.subarray(start + 3, start + 11));
                    const code = new TextDecoder('latin1').decode(data.subarray(start + 11, start + 14));
                    const app = APPLICATIONS[id + code];
                    // The loop count is its own sub-block after the 11-byte name: 1, then a 16-bit count.
                    const loopAt = start + 14;
                    const looping = app?.[0] === 'Looping' && data[loopAt] === 3 && data[loopAt + 1] === 1;
                    if (looping) loops = data[loopAt + 2] | (data[loopAt + 3] << 8);
                    const data_: Field[] = looping
                        ? [
                              {
                                  name: 'Loop count',
                                  offset: loopAt,
                                  length: 4,
                                  value: loops === 0 ? 'Forever' : plural(loops!, 'time'),
                                  note: 'How many times to play the animation through. 0 means forever.',
                                  term: 'Data Sub-block',
                                  children: [
                                      f('Size', loopAt, 1, bytesLabel(3), undefined, 'Block Size', 3),
                                      f('Sub-block ID', loopAt + 1, 1, 1, 'Says this sub-block is the loop count.', 'Sub-block ID'),
                                      f('Loop count', loopAt + 2, 2, loops === 0 ? '0 (forever)' : n(loops!), undefined, 'Loop Count', loops!),
                                  ],
                              },
                              ...subBlockFields(loopAt + 4, at, 'the application’s data'),
                          ]
                        : subBlockFields(start + 14, at, 'the application’s data');
                    if (list)
                        blockFields.push({
                            name: app ? app[0] : 'Application extension',
                            offset: start,
                            length: at - start,
                            value: looping ? (loops === 0 ? 'Loops forever' : `Loops ${plural(loops!, 'time')}`) : `${id}${code}`,
                            note: app ? app[1] : 'Data of a program’s own, which other programs pass over.',
                            term: 'Application Extension',
                            children: [
                                ...introducer(start, "an application's own data", 'Extension Label'),
                                f('Size', start + 2, 1, bytesLabel(11), 'How many bytes of fields follow: always 11.', 'Block Size', 11),
                                f('Application', start + 3, 8, id, 'Eight characters naming the program the data is for.', 'Application Identifier'),
                                f('Authentication code', start + 11, 3, code, 'Three bytes the program chooses, often a version.', 'Appl. Authentication Code'),
                                ...data_,
                            ],
                        });
                } else {
                    const known = { 0xf9: 'graphic control', 0x01: 'plain text', 0xff: 'application' }[label];
                    if (known)
                        warnings.push(
                            `The ${known} extension at byte ${n(start)} gives its fields ${bytesLabel(size)}, not the ${label === 0xf9 ? 4 : label === 1 ? 12 : 11} the spec fixes: it's passed over.`
                        );
                    if (list)
                        blockFields.push({
                            name: known ? `Extension (${known}, misshapen)` : `Extension ${byteHex(label)}`,
                            offset: start,
                            length: at - start,
                            value: bytesLabel(bytes.length),
                            note: known ? undefined : 'An extension the GIF89a spec doesn’t define, which programs pass over.',
                            children: [...introducer(start, known ?? 'none the spec defines', 'Extension Label'), ...subBlockFields(start + 2, at, 'the extension')],
                        });
                }
                continue;
            }
            if (kind === 0x2c) {
                const start = at;
                const [left, top, w, h, flags] = [b.u16(at + 1), b.u16(at + 3), b.u16(at + 5), b.u16(at + 7), b.u8(at + 9)];
                const hasLocal = (flags & 0x80) !== 0;
                const localSize = hasLocal ? 3 << ((flags & 7) + 1) : 0;
                const colorsAt = at + 10;
                const minAt = colorsAt + localSize;
                if (minAt >= data.length) {
                    warnings.push(`The image at byte ${n(start)} runs past the end of the file.`);
                    break;
                }
                images++;
                const minCodeSize = data[minAt];
                const body = subBlocks(minAt + 1);
                if (!body.complete) warnings.push(`Frame ${images}'s pixel data runs past the end of the file.`);
                at = body.end;
                const colors = hasLocal ? data.subarray(colorsAt, colorsAt + localSize) : globalColors;
                if (minCodeSize < 1 || minCodeSize > 11) warnings.push(`Frame ${images} has an LZW code size of ${minCodeSize}, which isn't allowed.`);
                else if (!colors.length) warnings.push(`Frame ${images} has no color table to draw it with.`);
                else
                    frames.push({
                        left,
                        top,
                        width: w,
                        height: h,
                        interlaced: (flags & 0x40) !== 0,
                        colors,
                        minCodeSize,
                        data: body.bytes,
                        transparent: pending?.transparent ?? null,
                        disposal: pending?.disposal ?? 0,
                        delay: pending?.delay ?? 0,
                    });
                pending = null;
                const p = start + 9;
                const codes =
                    list && minCodeSize >= 1 && minCodeSize <= 11 && steps.open
                        ? stepFields(body.bytes, 0, body.bytes.length, w * h, steps, (s) =>
                              lzwSteps(s, { bits: minCodeSize, highFirst: false, early: false, clear: 'Clear code', end: 'End of Information code', value: 'Color' })
                          )
                        : [];
                if (list)
                    blockFields.push({
                        name: `Frame ${images}`,
                        offset: start,
                        length: at - start,
                        value: `${w} × ${h} at ${left}, ${top}${flags & 0x40 ? ', interlaced' : ''}`,
                        note: 'A picture drawn on the screen: where it goes, its own colors if it has them, and its pixels.',
                        term: 'Table-Based Image',
                        children: [
                            {
                                name: 'Image descriptor',
                                offset: start,
                                length: 10,
                                value: `${w} × ${h} at ${left}, ${top}`,
                                note: 'Where the frame goes on the screen, how big it is, and how its pixels are stored.',
                                term: 'Image Descriptor',
                                children: [
                                    f('Separator', start, 1, '0x2C', 'Says a frame starts here.', 'Image Separator', '0x2C'),
                                    f('Left', start + 1, 2, plural(left, 'pixel'), 'Where the frame’s left edge is, from the screen’s.', 'Image Left Position', left),
                                    f('Top', start + 3, 2, plural(top, 'pixel'), 'Where the frame’s top edge is, from the screen’s.', 'Image Top Position', top),
                                    f('Width', start + 5, 2, plural(w, 'pixel'), 'How wide the frame is.', 'Image Width', w),
                                    f('Height', start + 7, 2, plural(h, 'pixel'), 'How high the frame is.', 'Image Height', h),
                                    {
                                        name: 'Flags',
                                        offset: p,
                                        length: 1,
                                        value: byteHex(flags),
                                        note: 'Five fields packed into one byte.',
                                        term: '<Packed Fields>',
                                        raw: flags.toString(2).padStart(8, '0'),
                                        children: [
                                            bits(
                                                p,
                                                'Local color table',
                                                7,
                                                7,
                                                hasLocal ? 'Yes' : 'No, it uses the global one',
                                                'Whether a color table of the frame’s own follows.',
                                                'Local Color Table Flag'
                                            ),
                                            bits(
                                                p,
                                                'Interlaced',
                                                6,
                                                6,
                                                flags & 0x40 ? 'Yes' : 'No',
                                                'Whether the rows are stored in four passes (every 8th row from the first, every 8th from the fifth, every 4th from the third, then every other row), so a rough picture shows before it’s all loaded.',
                                                'Interlace Flag'
                                            ),
                                            bits(
                                                p,
                                                'Sorted',
                                                5,
                                                5,
                                                flags & 0x20 ? 'Yes, the most used first' : 'No',
                                                'Whether the local color table is sorted with the most important colors first.',
                                                'Sort Flag'
                                            ),
                                            bits(p, 'Reserved', 4, 3, (flags >> 3) & 3, 'Always 0.', 'Reserved'),
                                            bits(
                                                p,
                                                'Local color table size',
                                                2,
                                                0,
                                                hasLocal ? plural(2 << (flags & 7), 'color') : `${flags & 7} (no table)`,
                                                'How many colors the local table holds: 2 to the power of this field plus 1. It’s 0 when there’s no table.',
                                                'Size of Local Color Table'
                                            ),
                                        ],
                                    },
                                ],
                            },
                            ...(hasLocal ? [colorTable(colorsAt, Math.min(localSize, Math.max(0, data.length - colorsAt)) / 3, false)] : []),
                            f(
                                'LZW code size',
                                minAt,
                                1,
                                minCodeSize,
                                `How many bits the color numbers take, at least 2. The LZW codes start a bit wider, at ${minCodeSize + 1}, and grow to at most 12.`,
                                'LZW Minimum Code Size'
                            ),
                            {
                                name: 'Pixel data',
                                offset: minAt + 1,
                                length: at - minAt - 1,
                                value: `${bytesLabel(body.bytes.length)} in ${plural(body.count, 'sub-block')}`,
                                note: `The pixels' color numbers, row by row, compressed with LZW, then cut into sub-blocks of up to 255 bytes.`,
                                term: 'Image Data',
                                children: subBlockFields(minAt + 1, at, 'the pixels', codes),
                            },
                        ],
                    });
                continue;
            }
            warnings.push(`Byte ${n(at)} (${byteHex(kind)}) doesn't start a block; stopped there.`);
            break;
        }
        if (!ended && !warnings.some((w) => /stopped there|past the end/.test(w))) warnings.push('There is no trailer (0x3B), so the file may be cut short.');
        if (blockFields.length >= MAX_FRAME_FIELDS * 2) warnings.push(`The first ${MAX_FRAME_FIELDS.toLocaleString('en-US')} or so blocks are in the fields.`);
        fields.push({ name: 'Blocks', offset: 13 + globalSize, length: at - 13 - globalSize, value: plural(frames.length, 'frame'), children: blockFields });
        const trailerEnd = at;
        if (at < data.length) fields.push(field('After the trailer', at, data.length - at, bytesLabel(data.length - at), "Not part of the picture; it's ignored."));
        if (!frames.length) throw new Error('No frames to draw.');

        // The screen, drawn frame by frame, unless the sizes are past what the app will draw (the structure is still all there).
        let screen: Screen | null = null;
        let preview: Preview | undefined;
        try {
            checkPixels(width, height, 'The screen');
            for (const [i, f] of frames.entries()) checkPixels(f.width, f.height, `Frame ${i + 1}`);
            screen = new Screen(width, height, frames);
        } catch (e) {
            if (!(e instanceof TooBig)) throw e;
            warnings.push(`Not drawn: ${e.message} Sizes like that mean a damaged file, or one made to exhaust memory.`);
        }
        const shown = frames.map((f) => shownFor(f.delay));
        const seconds = shown.reduce((n, d) => n + d, 0) / 100;
        if (screen) {
            const drawn = screen;
            const first = drawn.frame(0);
            if (frames.length === 1) {
                preview = { kind: 'picture', width, height, rgba: first };
            } else {
                // A video has one rate: tick at the delays' common divisor, and show each frame for as many ticks as its delay.
                const tick = shown.reduce(gcd);
                const ends: number[] = [];
                let total = 0;
                for (const d of shown) ends.push((total += d / tick));
                preview = {
                    kind: 'video',
                    width,
                    height,
                    frameCount: total,
                    fps: 100 / tick,
                    frame(index) {
                        let lo = 0;
                        let hi = ends.length - 1;
                        while (lo < hi) {
                            const mid = (lo + hi) >> 1;
                            if (ends[mid] > index) hi = mid;
                            else lo = mid + 1;
                        }
                        // A copy each time: what goes to the page is handed over, and gone from here after (and the screen
                        // keeps the frames it has drawn, to go back to).
                        return { rgba: drawn.frame(lo).slice() };
                    },
                };
            }
            if (comments.length)
                preview = {
                    kind: 'stack',
                    items: [
                        { title: frames.length === 1 ? 'Picture' : 'Animation', preview },
                        { title: 'Comments', preview: { kind: 'text', text: comments.join('\n\n') } },
                    ],
                };

            // Check every frame decodes, so damage shows up as the file opens rather than partway through playing (unless that's too much work to do up front).
            const work = frames.reduce((n, f) => n + width * height + f.width * f.height, 0);
            if (frames.length > 1 && work <= PREDECODE_PIXELS) for (let i = 1; i < frames.length; i++) screen.frame(i);
            append(warnings, screen.damaged);
            if (screen.outOfRange) warnings.push(`${screen.outOfRange.toLocaleString('en-US')} pixel${screen.outOfRange === 1 ? '' : 's'} use a color past the end of the color table, drawn black.`);
        }

        const interlaced = frames.filter((f) => f.interlaced).length;
        return {
            title: `${frames.length > 1 ? 'Animation' : 'Picture'} (GIF${version.slice(3)})`,
            summary: [
                ['Size', `${width} × ${height}`],
                ['Frames', String(frames.length)],
                ...(frames.length > 1
                    ? ([
                          ['Length', `${seconds.toFixed(2)} s`],
                          [
                              'Loops',
                              loops === null
                                  ? 'No loop count (most browsers play it once)'
                                  : loops === 0
                                    ? 'Forever'
                                    : `Loop count ${loops} (players differ on whether that counts the first time through)`,
                          ],
                      ] as [string, string][])
                    : []),
                ['Colors', hasGlobal ? `${globalSize / 3} in the global table${frames.some((f) => f.colors !== globalColors) ? ', and local tables' : ''}` : 'Local tables only'],
                ...(frames.some((f) => f.transparent !== null) ? ([['Transparency', 'Yes']] as [string, string][]) : []),
                ...(interlaced ? ([['Interlaced', interlaced === frames.length ? 'Yes' : `${interlaced} of ${frames.length} frames`]] as [string, string][]) : []),
            ],
            fields,
            preview,
            end: trailerEnd,
            warnings,
        };
    },
};

function join(parts: Uint8Array[]): Uint8Array {
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

export default parser;
