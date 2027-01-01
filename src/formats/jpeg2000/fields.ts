import { bytesLabel, field } from '../../core/bytes';
import { glimpse, n, plural, type Budget, type BitPart } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { BigReader } from '../../core/big-reader';
import {
    CAP,
    COC,
    COD,
    COM,
    CPF,
    CRG,
    EOC,
    EPH,
    indexSize,
    PLM,
    PLT,
    POC,
    PPM,
    PPT,
    PRF,
    QCC,
    QCD,
    RGN,
    SIZ,
    SOC,
    SOD,
    SOP,
    SOT,
    TLM,
    type Codestream,
    type Segment,
    type Size,
    type TilePart,
} from './codestream';
import type { Packet } from './packets';

/**
 * A JPEG 2000 codestream's parts as fields, named as T.800's Annex A names them (Xsiz, Scod, SPqcd…).
 */

/** Each marker's code, its name in words, and what it's for. */
const MARKERS: Record<number, [string, string, string]> = {
    [SOC]: ['SOC', 'Start of codestream', 'Every JPEG 2000 codestream starts with this marker.'],
    [CAP]: ['CAP', 'Extended capabilities', 'Which later parts of the standard a reader needs, such as Part 15, high-throughput coding.'],
    [SIZ]: ['SIZ', 'Picture and tile size', 'How large the picture is, how it’s cut into tiles, and its components (colors). All sizes are on one grid that the components share.'],
    [COD]: ['COD', 'Coding style', 'How the picture is coded: the order its data comes in, and how it was transformed and cut up. It goes for every component without a style of its own.'],
    [COC]: ['COC', 'Coding style of one component', 'How one component is coded, when it isn’t as the rest are.'],
    [TLM]: ['TLM', 'Tile-part lengths', 'How long each tile part is, so a reader can go straight to the one it wants.'],
    [PRF]: ['PRF', 'Profile', 'The limits the codestream keeps to, when the picture’s size segment has no number for them.'],
    [PLM]: ['PLM', 'Packet lengths', 'How long each packet of every tile part is.'],
    [PLT]: ['PLT', 'Packet lengths', 'How long each packet of this tile part is.'],
    [CPF]: ['CPF', 'Corresponding profile', 'The profile the picture would keep to if its blocks were coded the original way, not with high throughput.'],
    [QCD]: ['QCD', 'Quantization', 'How finely each band of detail was rounded: the larger its step, the more was thrown away. It goes for every component without one of its own.'],
    [QCC]: ['QCC', 'Quantization of one component', 'How finely one component was rounded, when it isn’t as the rest are.'],
    [RGN]: ['RGN', 'Region of interest', 'Part of the picture was coded first, and better: its numbers were raised above all the others.'],
    [POC]: ['POC', 'Progression order changes', 'The order the data comes in, when it changes part of the way: one run through part of the picture after another.'],
    [PPM]: ['PPM', 'Packed packet headers', 'Every packet’s header, gathered here instead of before each packet.'],
    [PPT]: ['PPT', 'Packed packet headers', 'The headers of this tile’s packets, gathered here instead of before each packet.'],
    [CRG]: ['CRG', 'Component registration', 'How far each component sits from the grid’s points, for putting colors exactly over one another.'],
    [COM]: ['COM', 'Comment', 'Text or data about the picture, which isn’t drawn: usually the program that made it.'],
    [SOT]: ['SOT', 'Start of tile part', 'Which tile this is a part of, and how long it is.'],
    [SOP]: ['SOP', 'Start of packet', 'Marks where a packet starts, so a reader can find its place again after damage.'],
    [EPH]: ['EPH', 'End of packet header', 'Marks where a packet’s header ends.'],
    [SOD]: ['SOD', 'Start of data', 'The coded data starts right after this.'],
    [EOC]: ['EOC', 'End of codestream', 'Every codestream ends with this marker.'],
};

export const ORDERS: Record<number, string> = {
    0: 'By quality (layer, resolution, component, position)',
    1: 'By resolution, then quality (resolution, layer, component, position)',
    2: 'By resolution, then place (resolution, position, component, layer)',
    3: 'By place (position, component, resolution, layer)',
    4: 'By component (component, position, resolution, layer)',
};
const ORDER_NOTE = 'What a reader gets first as the file comes in: the whole picture getting better, getting larger, or filling in from the top.';

/** Rsiz's lower bits (Table A.10). */
function profileOf(v: number): string {
    const level = v & 15;
    const named: Record<number, string> = {
        0: 'No limits',
        1: 'Profile 0',
        2: 'Profile 1',
        3: '2K digital cinema',
        4: '4K digital cinema',
        5: 'Scalable 2K digital cinema',
        6: 'Scalable 4K digital cinema',
        7: 'Long-term storage of cinema',
        0x306: 'Broadcast, lossless, several tiles, level 6',
        0x307: 'Broadcast, lossless, several tiles, level 7',
        0xfff: 'Given by a profile segment (PRF)',
    };
    if (named[v]) return named[v];
    const family = [
        '',
        'Broadcast, one tile',
        'Broadcast, several tiles',
        '',
        '2K film master, lossy',
        '4K film master, lossy',
        '8K film master, lossy',
        '2K film master, lossless',
        '4K film master, lossless',
        '8K film master, lossless',
    ][v >> 8];
    return family ? `${family}, level ${level}` : `Unknown (${v})`;
}

const SAMPLE: BitPart[] = [
    [0, 7, 'Bits', undefined, 'How many bits each sample has, less 1.', (v) => plural(v + 1, 'bit')],
    [7, 1, 'Signed', undefined, 'Whether the samples can be below zero.'],
];
export const sampleBits = (v: number) => `${plural((v & 127) + 1, 'bit')}${v > 127 ? ', signed' : ''}`;
/** A byte with a sample's bits, less one, and its sign. */
export const readSampleBits = (r: BigReader, name: string, term: string, note?: string) => r.bits(name, term, 1, SAMPLE, note, sampleBits);

const BLOCK_STYLE: BitPart[] = [
    [0, 1, 'Skips the arithmetic coder', undefined, 'The lowest bits, which are close to noise, are stored as they are: faster, and hardly larger.'],
    [1, 1, 'Forgets after each pass', undefined, 'What the coder has learned starts over with each coding pass.'],
    [2, 1, 'Ends each pass', undefined, 'Each coding pass ends on its own, so several can be decoded at once and damage doesn’t spread.'],
    [3, 1, 'Looks only back', undefined, 'How a bit is guessed doesn’t depend on rows after it, so passes can be decoded side by side.'],
    [4, 1, 'Ends in a set way', undefined, 'Each pass ends with bits a reader can check for damage.'],
    [5, 1, 'Check marks', undefined, 'Four known bits come after each bit-plane: when they come out wrong, the block is damaged.'],
    [6, 1, 'High throughput', undefined, 'The blocks are coded the way of Part 15 (HTJ2K), which is about ten times as fast to decode, and makes files a little larger.'],
    [7, 1, 'Both ways of coding', undefined, 'Only some of the blocks may be coded with high throughput. Nothing says which: how a block’s length is written tells.'],
];

/** What T.814's own part of the CAP segment says (Table A.2): what a reader of high-throughput pictures has to be ready for. */
const FAST_NEEDS: BitPart[] = [
    [
        0,
        5,
        'Largest numbers',
        'MAGB',
        'How many bits the numbers that a fast block’s first pass gives can take, so a reader knows which arithmetic will do.',
        (v) => `${plural(largestBits(v), 'bit')}`,
    ],
    [5, 1, 'Lossy wavelets', 'HTIRV', 'Whether fast blocks may be used with the wavelet that loses something (9/7).'],
    [6, 5, 'Reserved', undefined],
    [11, 1, 'Tiles may differ', 'HETEROGENEOUS', 'Whether tiles may have settings of their own, so that the main header isn’t enough to get ready for them all.'],
    [12, 1, 'Region of interest', 'RGN', 'Whether part of the picture may be coded before the rest.'],
    [13, 1, 'Several versions of a block', 'MULTIHT', 'Whether a block may be there more than once, each time finer, so that a smaller file can be made without coding it again.'],
    [14, 2, 'Which blocks are fast', 'HTONLY, HTDECLARED, MIXED', 'Whether blocks coded the original way may be there too.', (v) => FAST_BLOCKS[v]],
];
const FAST_BLOCKS = ['All', 'Unknown (1)', 'All or none of each tile’s component', 'Any of them'];
/** Section A.3.7. */
const largestBits = (v: number) => (v < 20 ? v + 8 : v < 31 ? 4 * (v - 19) + 27 : 74);

function readStyle(r: BigReader, end: number, own: boolean): void {
    const levels = r.u8('Wavelet levels', 'SP: number of decomposition levels', {
        note: 'How many times the picture was halved. Each leaves a half-size picture, and the detail to get back from it: a reader can stop at any of the sizes.',
        show: (v) => `${v} (${plural(v + 1, 'resolution')})`,
    });
    const size = (v: number) => `${n(2 ** ((v & 15) + 2))} samples`;
    r.u8('Code-block width', 'SP: xcb', { note: 'The bands are cut into blocks, each coded on its own: this is how wide they are, as a power of two less 2.', show: size });
    r.u8('Code-block height', 'SP: ycb', { note: 'How high they are, the same way.', show: size });
    r.bits('Code-block style', 'SP: code-block style', 1, BLOCK_STYLE, 'Changes to how the blocks are coded, for speed or to stand up to damage.');
    r.pick(
        'Wavelet',
        'SP: transformation',
        1,
        { 0: '9/7 (lossy)', 1: '5/3 (can be lossless)' },
        'The filter that splits the picture into sizes. The 9/7 works in fractions and compresses better; the 5/3 in whole numbers, which can be undone exactly.'
    );
    for (let i = 0; own && i <= levels && r.at < end; i++)
        r.bits(
            `Precincts at resolution ${i}`,
            'SP: precinct size',
            1,
            [
                [0, 4, 'Width', 'PPx', 'As a power of two.', (v) => `${n(2 ** v)} samples`],
                [4, 4, 'Height', 'PPy', 'As a power of two.', (v) => `${n(2 ** v)} samples`],
            ],
            i ? undefined : 'How large an area each packet covers at this size, the smallest first: smaller ones let a reader get only part of the picture.',
            (v) => `${n(2 ** (v & 15))} × ${n(2 ** (v >> 4))}`
        );
}

const component = (r: BigReader, size: Size, term: string, note = 'Which component this is for, counting from 0.') =>
    indexSize(size) === 1 ? r.u8('Component', term, { note }) : r.u16('Component', term, { note });

/** What a band is called, in the order its step sizes come (section F.3.1). */
function bandName(i: number, levels: number): string {
    if (!i) return 'Smallest picture';
    const level = levels - Math.floor((i - 1) / 3);
    return `Level ${level}, ${['across', 'down', 'diagonal'][(i - 1) % 3]}`;
}

function readSteps(r: BigReader, end: number, term: string): void {
    const from = r.at;
    const kind = r.u8At(r.at) & 31;
    r.bits(
        'Kind',
        `S${term}`,
        1,
        [
            [0, 5, 'Rounding', undefined, undefined, { 0: 'None', 1: 'One step, which gives the rest', 2: 'A step for each band' }],
            [5, 3, 'Guard bits', undefined, 'Room at the top for numbers that come out larger than expected.'],
        ],
        'How the numbers were rounded before coding.',
        (v) => `${['No rounding', 'One step for all', 'A step for each band'][v & 31] ?? 'Unknown'}, ${plural(v >> 5, 'guard bit')}`
    );
    const wide = kind ? 2 : 1;
    const count = Math.floor((end - from - 1) / wide);
    const levels = Math.ceil((count - 1) / 3);
    const first = kind
        ? 'How large the smallest step of this band is: a power of two (the larger the number, the finer), and a fraction on top.'
        : 'How many bits this band’s numbers can need. Nothing was rounded.';
    for (let i = 0; i < count; i++) {
        const name = kind === 1 ? 'Step' : bandName(i, levels);
        const note = i ? undefined : first;
        if (kind)
            r.bits(
                name,
                `SP${term}`,
                2,
                [
                    [11, 5, 'Exponent', 'ε', 'The power of two.'],
                    [0, 11, 'Mantissa', 'μ', 'The fraction, in 2048ths.'],
                ],
                note,
                (v) => `2^−${v >> 11} × ${(1 + (v & 2047) / 2048).toFixed(3)}`
            );
        else r.bits(name, `SP${term}`, 1, [[3, 5, 'Exponent', 'ε']], note, (v) => plural(v >> 3, 'bit'));
    }
}

/** A list of packet lengths: seven bits to a byte, its top bit set when there's more. */
function packetLengths(d: Uint8Array, at: number, end: number): string {
    const out: number[] = [];
    let count = 0;
    for (let p = at, v = 0; p < end; p++) {
        v = v * 128 + (d[p] & 127);
        if (d[p] & 128) continue;
        if (count++ < 8) out.push(v);
        v = 0;
    }
    return `${plural(count, 'length')}: ${out.map(n).join(', ')}${count > out.length ? '…' : ''}`;
}

/** One marker segment. */
export function segmentField(d: Uint8Array, s: Segment, size: Size, budget: Budget): Field {
    const [code, name, note] = MARKERS[s.code] ?? [`0x${s.code.toString(16).toUpperCase()}`, 'Unknown marker', 'A marker T.800 doesn’t have. Readers pass over it by its length.'];
    const stored = `FF ${(s.code & 255).toString(16).toUpperCase().padStart(2, '0')}`;
    if (s.end - s.at === 2) return field(name, s.at, 2, stored, note, code);
    const r = new BigReader(d, s.at);
    r.push(field('Marker', s.at, 2, `${code} (${name.toLowerCase()})`, undefined, code, stored));
    r.at += 2;
    r.u16('Length', `L${code.toLowerCase()}`, { note: 'How many bytes the segment takes, counting these two but not the marker.', show: bytesLabel });
    const end = s.end;
    let value: string | undefined;
    if (s.code === SIZ) value = readSizeFields(r, size, end);
    else if (s.code === COD) {
        const flags = r.bits(
            'Style',
            'Scod',
            1,
            [
                [0, 1, 'Precincts given', undefined, 'The sizes of the precincts come below; otherwise each is the whole picture.'],
                [1, 1, 'Packets may be marked', 'SOP', 'A start-of-packet marker may come before each packet.'],
                [2, 1, 'Packet headers’ ends are marked', 'EPH'],
            ],
            'What else is in the codestream.'
        );
        const order = r.pick('Order', 'SGcod: progression order', 1, ORDERS, ORDER_NOTE);
        const layers = r.u16('Layers', 'SGcod: number of layers', { note: 'How many steps of quality the data is split into: the first gives a rough picture, and each after it makes it better.' });
        r.pick(
            'Color mixing',
            'SGcod: multiple component transformation',
            1,
            { 0: 'None', 1: 'The first three components' },
            'Whether red, green and blue were turned into brightness and two differences, which compress better.'
        );
        readStyle(r, end, (flags & 1) === 1);
        value = `${plural(d[s.body + 5] + 1, 'resolution')}, ${plural(layers, 'layer')}, ${(ORDERS[order] ?? 'unknown order').split(' (')[0].toLowerCase()}`;
    } else if (s.code === COC) {
        value = `Component ${component(r, size, 'Ccoc')}`;
        const flags = r.bits('Style', 'Scoc', 1, [[0, 1, 'Precincts given', undefined, 'The sizes of the precincts come below.']]);
        readStyle(r, end, (flags & 1) === 1);
    } else if (s.code === QCD) readSteps(r, end, 'qcd');
    else if (s.code === QCC) {
        value = `Component ${component(r, size, 'Cqcc')}`;
        readSteps(r, end, 'qcc');
    } else if (s.code === RGN) {
        value = `Component ${component(r, size, 'Crgn')}`;
        r.pick('Kind', 'Srgn', 1, { 0: 'Raised above the rest' }, 'How the region is told from the rest: its numbers are all larger than any outside it.');
        r.u8('Raised by', 'SPrgn', { note: 'How many bits its numbers were shifted up.', show: (v) => plural(v, 'bit') });
    } else if (s.code === POC) {
        const wide = indexSize(size);
        let count = 0;
        while (r.at + 5 + 2 * wide <= end && budget.open) {
            count++;
            const f = r.group(
                `Run ${count}`,
                undefined,
                () => {
                    const first = r.u8('First resolution', 'RSpoc');
                    const from = component(r, size, 'CSpoc', 'The first component.');
                    const layers = r.u16('Up to layer', 'LYEpoc', { note: 'The layer it stops before. Packets that came in an earlier run don’t come again.' });
                    const last = r.u8('Up to resolution', 'REpoc', { note: 'The resolution it stops before.' });
                    const to = component(r, size, 'CEpoc', 'The component it stops before; 0 for all.');
                    r.pick('Order', 'Ppoc', 1, ORDERS, ORDER_NOTE);
                    return `Resolutions ${first} to ${last - 1}, components ${from} to ${(to || size.components.length) - 1}, ${plural(layers, 'layer')}`;
                },
                'One run through part of the picture, with its own order.'
            );
            if (f) budget.take(f);
        }
        value = plural(count, 'run');
    } else if (s.code === TLM) {
        r.u8('Index', 'Ztlm', { note: 'Which of these segments this is, from 0: their lists go end to end.' });
        const sizes = r.bits('Sizes', 'Stlm', 1, [
            [4, 2, 'Bytes per tile number', 'ST', 'With none, the tiles come in order, in one part each.', (v) => plural(v, 'byte')],
            [6, 1, 'Bytes per length', 'SP', undefined, (v) => plural(v ? 4 : 2, 'byte')],
        ]);
        const tile = (sizes >> 4) & 3;
        const each = tile + (sizes & 64 ? 4 : 2);
        const count = Math.floor((end - r.at) / each);
        for (let i = 0; i < count && budget.open; i++) {
            const number = tile === 1 ? r.u8At(r.at) : tile === 2 ? r.u16At(r.at) : i;
            const length = sizes & 64 ? r.u32At(r.at + tile) : r.u16At(r.at + tile);
            const f = r.push(field(`Tile ${n(number)}’s part`, r.at, each, bytesLabel(length), undefined, tile ? 'Ttlm, Ptlm' : 'Ptlm', length));
            r.at += each;
            budget.take(f);
        }
        value = plural(count, 'length');
    } else if (s.code === PLM || s.code === PLT) {
        r.u8('Index', s.code === PLM ? 'Zplm' : 'Zplt', { note: 'Which of these segments this is, from 0: their lists go end to end.' });
        if (s.code === PLM) r.bytes('Lengths', 'Nplm, Iplm', end - r.at, 'For each tile part, a count of bytes, then its packets’ lengths, seven bits to a byte.');
        else {
            value = packetLengths(d, r.at, end);
            r.push(field('Lengths', r.at, end - r.at, value, 'Each packet’s length, seven bits to a byte: a byte’s top bit says there’s more.', 'Iplt'));
            r.at = end;
        }
    } else if (s.code === PPM || s.code === PPT) {
        r.u8('Index', s.code === PPM ? 'Zppm' : 'Zppt', { note: 'Which of these segments this is, from 0: their data goes end to end.' });
        r.bytes('Headers', s.code === PPM ? 'Nppm, Ippm' : 'Ippt', end - r.at, 'The packets’ headers, one after another: which blocks each has data for, and how much.');
    } else if (s.code === CRG) {
        for (let i = 0; r.at + 4 <= end && budget.open; i++) {
            const c = size.components[i];
            const at = (v: number, d: number) => `${((v / 65536) * d).toFixed(3)} of a point`;
            r.u16(`Component ${i}, across`, 'Xcrg', { show: (v) => at(v, c?.dx ?? 1) });
            r.u16(`Component ${i}, down`, 'Ycrg', { show: (v) => at(v, c?.dy ?? 1) });
            budget.take(field('', 0, 0), field('', 0, 0));
        }
    } else if (s.code === COM) {
        const kind = r.pick('Kind', 'Rcom', 2, { 0: 'Data', 1: 'Text (Latin)' }, 'What the comment’s bytes are.');
        if (kind === 1) {
            const text = new TextDecoder('iso-8859-15').decode(d.subarray(r.at, end));
            value = glimpse(text);
            r.push(field('Text', r.at, end - r.at, text, undefined, 'Ccom'));
        } else r.push(field('Data', r.at, end - r.at, bytesLabel(end - r.at), undefined, 'Ccom'));
        r.at = end;
    } else if (s.code === SOT) {
        const tile = r.u16('Tile', 'Isot', { note: 'Which tile, counting from 0 along each row.' });
        r.u32('Tile part’s length', 'Psot', { note: 'From this segment’s marker to the end of the part’s data.', show: (v) => (v ? bytesLabel(v) : 'Up to the end of the codestream') });
        const part = r.u8('Part', 'TPsot', { note: 'Which part of the tile this is, counting from 0.' });
        r.u8('Parts', 'TNsot', { note: 'How many parts the tile has.', show: (v) => (v ? n(v) : 'Not said here') });
        value = `Tile ${n(tile)}, part ${part}`;
    } else if (s.code === CAP) {
        const bits = r.u32('Parts needed', 'Pcap', {
            note: 'A bit for each part of the standard, the highest for Part 1.',
            hex: true,
            show: (v) =>
                Array.from({ length: 32 }, (_, i) => i + 1)
                    .filter((i) => (v >>> (32 - i)) & 1)
                    .map((i) => `Part ${i}`)
                    .join(', ') || 'None',
        });
        for (let i = 1; i <= 32 && r.at + 2 <= end; i++) {
            if (!((bits >>> (32 - i)) & 1)) continue;
            if (i === 15)
                r.bits('High throughput', 'Ccap15', 2, FAST_NEEDS, 'What a reader of high-throughput pictures has to be ready for.', (v) => `Fast blocks: ${FAST_BLOCKS[v >> 14].toLowerCase()}`);
            else r.u16(`Part ${i}’s own`, `Ccap${i}`, { note: 'What of that part is used, as it defines.', hex: true });
        }
    } else if (s.code === PRF || s.code === CPF) {
        let number = s.code === PRF ? 4095 : -1;
        for (let i = 0; r.at + 2 <= end && budget.open; i++)
            number += r.u16('Profile number', s.code === PRF ? 'Pprf' : 'Pcpf', { note: `Part of a number, the lowest 16 bits first, ${s.code === PRF ? 'less 4,095' : 'plus 1'}.` }) * 2 ** (16 * i);
        value = s.code === CPF && number >= 0 && number < 4095 ? profileOf(number) : `Profile ${n(number)}`;
    }
    if (r.at < end) r.bytes(MARKERS[s.code] ? 'More' : 'Data', undefined, end - r.at, MARKERS[s.code] ? 'Bytes past what the segment should have.' : undefined);
    const f = {
        ...field(name, s.at, s.end - s.at, value, note, code),
        // A damaged segment can end before what it should hold.
        children: r.fields.filter((c) => c.offset < end || (c.offset === end && !c.length)).map((c) => (c.offset + c.length <= end ? c : { ...c, length: end - c.offset, children: undefined })),
    };
    budget.take(f);
    return f;
}

function readSizeFields(r: BigReader, size: Size, end: number): string {
    r.bits(
        'Capabilities',
        'Rsiz',
        2,
        [
            [0, 14, 'Profile', undefined, 'The limits the picture keeps to, so a simple reader knows whether it can show it.', (v) => profileOf(v & 0xfff)],
            [14, 1, 'Uses later parts', undefined, 'An extended capabilities segment (CAP) says which.'],
            [15, 1, 'Uses Part 2', undefined, 'Extensions to the coding, from T.801.'],
        ],
        'What a reader has to be able to do.',
        (v) => `${profileOf(v & 0xfff)}${v & 0x8000 ? ', with Part 2’s extensions' : ''}${v & 0x4000 ? ', with later parts' : ''}`
    );
    r.u32('Right edge', 'Xsiz', { note: 'Where the picture ends on the grid, across. Its width is this less its left edge.' });
    r.u32('Bottom edge', 'Ysiz', { note: 'Where it ends, down.' });
    r.u32('Left edge', 'XOsiz', { note: 'Where the picture starts on the grid, usually 0. A picture cropped without coding it again starts further in.' });
    r.u32('Top edge', 'YOsiz');
    r.u32('Tile width', 'XTsiz', { note: 'The picture is cut into tiles, each coded apart. One as large as the picture means there’s only one.' });
    r.u32('Tile height', 'YTsiz');
    r.u32('Tiles’ left edge', 'XTOsiz', { note: 'Where the first tile starts on the grid.' });
    r.u32('Tiles’ top edge', 'YTOsiz');
    r.u16('Components', 'Csiz', { note: 'How many there are: 1 for gray, 3 for color, and often another for how opaque each pixel is.' });
    // A picture can have thousands, all alike.
    const shown = Math.min(size.components.length, 64);
    for (let i = 0; i < shown; i++) {
        const c = size.components[i];
        r.group(`Component ${i}`, undefined, () => {
            readSampleBits(r, 'Sample size', 'Ssiz');
            r.u8('Every points across', 'XRsiz', { note: 'How many of the grid’s points each sample covers: 2 where color is stored at half the width.' });
            r.u8('Every points down', 'YRsiz');
            return `${sampleBits((c.bits - 1) | (c.signed ? 128 : 0))}${c.dx > 1 || c.dy > 1 ? `, one sample for every ${c.dx} × ${c.dy} points` : ''}`;
        });
    }
    if (shown < size.components.length)
        r.bytes(`Components ${shown} to ${n(size.components.length - 1)}`, 'Ssiz, XRsiz, YRsiz', Math.min(end - r.at, (size.components.length - shown) * 3), 'Three bytes each, as those before.');
    return `${n(size.x1 - size.x0)} × ${n(size.y1 - size.y0)}, ${plural(size.components.length, 'component')}, ${plural(size.across * size.down, 'tile')}`;
}

/** The most packets of a tile part shown one by one. */
const MOST_PACKETS = 400;

/** A tile part: its header, and its data as packets, as far as they were read. `packets` places are in the file. */
export function tilePartField(d: Uint8Array, part: TilePart, size: Size, packets: Packet[], budget: Budget): Field {
    const children = part.segments.map((s) => segmentField(d, s, size, budget));
    const length = part.end - part.data;
    if (length > 0) {
        const shown: Field[] = [];
        for (const p of packets.slice(0, MOST_PACKETS)) {
            if (!budget.open) break;
            const f: Field = {
                ...field(
                    `Packet ${n(shown.length)}`,
                    p.at,
                    p.end - p.at,
                    `Resolution ${p.resolution}, layer ${p.layer}, component ${p.component}${p.precinct ? `, precinct ${n(p.precinct)}` : ''}`,
                    shown.length ? undefined : 'One step of quality, of one component, at one size, for one area.',
                    'Packet'
                ),
            };
            if (p.body > p.at)
                f.children = [
                    field('Header', p.at, p.body - p.at, bytesLabel(p.body - p.at), 'Which code-blocks the packet has data for, and how many bytes of each.', 'Packet header'),
                    ...(p.end > p.body ? [field('Body', p.body, p.end - p.body, bytesLabel(p.end - p.body), 'The blocks’ coded bits, from the arithmetic coder.', 'Packet body')] : []),
                ];
            budget.take(f);
            shown.push(f);
        }
        const last = shown.at(-1);
        const done = last ? last.offset + last.length : part.data;
        if (shown.length && done < part.end)
            shown.push(
                field(
                    packets.length > shown.length ? 'More packets' : 'The rest',
                    done,
                    part.end - done,
                    bytesLabel(part.end - done),
                    packets.length > shown.length ? 'More of the same, not shown one by one.' : 'What’s after the last whole packet.'
                )
            );
        children.push({
            ...field(
                'Coded data',
                part.data,
                length,
                `${bytesLabel(length)}${packets.length ? `, ${plural(packets.length, 'packet')}` : ''}`,
                'The tile’s packets: its picture, a step at a time.',
                'Bit stream'
            ),
            children: shown.length ? shown : undefined,
        });
    }
    return {
        ...field(
            `Tile ${n(part.tile)}${part.part || part.parts > 1 ? `, part ${part.part}` : ''}`,
            part.at,
            part.end - part.at,
            bytesLabel(part.end - part.at),
            'A tile, or a part of one: a header, then its coded data.',
            'Tile-part'
        ),
        children,
    };
}

/** Every part of a codestream, in order. */
export function codestreamFields(d: Uint8Array, cs: Codestream, packets: Map<TilePart, Packet[]>, budget: Budget): Field[] {
    const out = cs.main.map((s) => segmentField(d, s, cs.size, budget));
    let left: Field | null = null;
    for (const part of cs.tileParts) {
        if (budget.open) out.push(tilePartField(d, part, cs.size, packets.get(part) ?? [], budget));
        else if (left) left.length = part.end - left.offset;
        else out.push((left = field('More tile parts', part.at, part.end - part.at, undefined, 'More of the same: there are too many to show them all.', 'Tile-part')));
    }
    if (cs.endMarker !== null) out.push(field('End of codestream', cs.endMarker, 2, 'FF D9', MARKERS[EOC][2], 'EOC'));
    return out;
}
