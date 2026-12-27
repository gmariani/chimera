import { bytesLabel, hex } from '../../core/bytes';
import { n, numberText, plural } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { ilog, listText, PackedBits, Stop } from './bits';

/**
 * Vorbis's setup header, bit by bit: the codebooks the sound was packed with, and how a player rebuilds the sound from
 * their codes. In order: codebooks, time transforms (never used), floors (the rough curve of loudness over pitch),
 * residues (the detail left once the curve is taken away), mappings (which floor and residue each channel uses, and which
 * channels were combined) and modes (which of the two block sizes, and which mapping). The Vorbis I specification's
 * sections 3.2.1, 4.2.4, 6.2.1, 7.2.2 and 8.6.1, whose names the fields' terms are
 * (https://xiph.org/vorbis/doc/Vorbis_I_spec.html).
 */

export interface VorbisSetup {
    books: number;
    /** For each mode, whether its blocks are long ones. */
    modes: boolean[];
    fields: Field[];
}

/** A codebook, as far as the rest of the header depends on it. */
interface Book {
    dimensions: number;
    entries: number;
    /** Whether its codes stand for lists of values, not only for their own number. */
    values: boolean;
}

/** Vorbis's own way to store a number with a fraction (section 9.2.2). */
const float32 = (v: number) => (v >= 2 ** 31 ? -1 : 1) * (v % 2 ** 21) * 2 ** ((Math.floor(v / 2 ** 21) & 0x3ff) - 788);

/** The most values that, taken `dimensions` at a time, make no more than `entries` lists (section 9.2.3). */
function lookup1(entries: number, dimensions: number): number {
    let v = Math.floor(entries ** (1 / dimensions));
    while ((v + 1) ** dimensions <= entries) v++;
    while (v > 0 && v ** dimensions > entries) v--;
    return v;
}

type Warn = (message: string) => void;

function codebook(b: PackedBits, k: number, books: Book[], warn: Warn): void {
    const name = `Codebook ${k}`;
    b.group(name, undefined, 'One table of codes. The values that come up most have the shortest codes, so the sound takes less room.', () => {
        b.number('Start mark', undefined, 24, 'Starts every codebook: the bytes 42 43 56, “BCV”.', (v) => {
            if (v !== 0x564342) throw new Stop(`${name} doesn’t start with its mark, so the setup header is damaged: players refuse it.`);
            return `0x${hex(v, 6)}`;
        });
        const dimensions = b.number('Values per code', 'codebook_dimensions', 16, 'How many values one code stands for. Packing several at once takes less room.');
        const entries = b.number('Entries', 'codebook_entries', 24, 'How many different codes the table has room for.');
        const ordered = b.yes('In order of length', 'ordered', 'Whether the codes go from short to long. If so, it only says how many there are of each length.');
        /** How many codes there are of each length. */
        const lengths = new Array<number>(33).fill(0);
        const first: string[] = [];
        let from = b.at;
        let used = 0;
        if (ordered) {
            let length = b.read(5) + 1;
            for (let at = 0; at < entries; length++) {
                const count = b.read(ilog(entries - at));
                at += count;
                if (at > entries) throw new Stop(`${name} has more codes than its ${n(entries)} entries: a player that doesn’t check would write past its table.`);
                if (length > 32 && count) throw new Stop(`${name} has codes longer than 32 bits, which Vorbis doesn’t allow: players refuse it.`);
                if (length > 32) throw new Stop(`${name} never says how long all its codes are: players refuse it.`);
                lengths[length] += count;
            }
            used = entries;
        } else {
            const sparse = b.yes('Some unused', 'sparse', 'Whether some entries have no code. If so, each has a bit that says whether it’s used.');
            from = b.at;
            // Each takes a bit at least, so a count that can't be right stops here and not after a long loop.
            b.need(entries * (sparse ? 1 : 5));
            for (let i = 0; i < entries; i++) {
                const length = sparse && !b.read(1) ? 0 : b.read(5) + 1;
                if (length) {
                    lengths[length]++;
                    used++;
                }
                if (first.length < 25) first.push(length ? String(length) : '–');
            }
        }
        const shown = lengths.flatMap((count, length) => (count ? [[length, count]] : []));
        const range = shown.length ? `${plural(used, 'code')} of ${shown[0][0]}${shown.length > 1 ? ` to ${shown.at(-1)![0]}` : ''} ${shown.at(-1)![0] === 1 ? 'bit' : 'bits'}` : 'No codes';
        b.note('Code lengths', 'codebook_codeword_lengths', from, range, 'How many bits each entry’s code takes. The codes themselves aren’t stored: a player works them out from the lengths.').facts =
            [...(first.length ? ([['By entry', listText(first, 24)]] as [string, string][]) : []), ...shown.map(([length, count]): [string, string] => [plural(length, 'bit'), plural(count, 'code')])];
        // The codes must use up every pattern of bits: each of n bits uses 1 in 2^n. A table of one code is let be, as the
        // specification's errata of 2015 has it.
        const share = lengths.reduce((sum, count, length) => (length ? sum + count * 2 ** (32 - length) : sum), 0);
        if (share !== 2 ** 32 && !(used === 1 && lengths[1] === 1))
            warn(`${name}’s codes ${share > 2 ** 32 ? 'are too many for their lengths, so they can’t be told apart' : 'leave some patterns of bits with no meaning'}: players refuse it.`);

        const lookup = b.number(
            'Stands for',
            'codebook_lookup_type',
            4,
            'What a code gives: its own number, or a list of values.',
            (v) => ['Its own number', 'Values, combined from a short list', 'Values, all listed'][v] ?? `Unknown (${v})`
        );
        books.push({ dimensions, entries, values: lookup > 0 });
        if (lookup > 2) throw new Stop(`${name} gives values in a way Vorbis doesn’t have (${lookup}): players refuse it.`);
        if (lookup) {
            const least = float32(b.number('Lowest value', 'codebook_minimum_value', 32, 'Added to every value below.', (v) => numberText(float32(v))));
            const step = float32(b.number('Step', 'codebook_delta_value', 32, 'The stored values are multiplied by this.', (v) => numberText(float32(v))));
            const bits = b.number('Bits per value', 'codebook_value_bits', 4, 'How many bits each stored value takes. It’s stored less 1.', (v) => n(v + 1)) + 1;
            const running = b.yes('Added up', 'codebook_sequence_p', 'Whether each value of a list is added to the one before it.');
            if (!dimensions) throw new Stop(`${name}’s codes stand for no values, but it lists some: players refuse it.`);
            const count = lookup === 1 ? lookup1(entries, dimensions) : entries * dimensions;
            b.need(count * bits);
            const start = b.at;
            const values: string[] = [];
            const stored: number[] = [];
            for (let i = 0; i < count; i++) {
                const v = b.read(bits);
                if (i < 17) {
                    stored.push(v);
                    values.push(numberText(Number((v * step + least).toPrecision(6))));
                }
            }
            b.note(
                'Values',
                'codebook_multiplicands',
                start,
                listText(values),
                `${lookup === 1 ? `Every way to pick ${dimensions === 1 ? 'one' : n(dimensions)} of these makes a list, in order, one for each entry.` : 'The lists, one after another.'} They’re shown with the step and the lowest value worked in${running ? ', but not added up' : ''}.`,
                listText(stored)
            );
        }
        return `${plural(used, 'code')}${lookup ? `, ${plural(dimensions, 'value')} each` : ''}`;
    });
}

/** The loudness curve as Vorbis's first encoders had it: the shape of a filter. */
function floor0(b: PackedBits, checkBook: (book: number, where: string) => void, where: string): string {
    const order = b.number('Order', 'floor0_order', 8, 'How many numbers describe the curve.');
    b.number('Rate', 'floor0_rate', 16, 'The sample rate the curve is for.', (v) => `${n(v)} Hz`);
    b.number('Steps of pitch', 'floor0_bark_map_size', 16, 'How many steps the range of pitches is divided in, by how the ear hears them (the Bark scale).');
    b.number('Loudness bits', 'floor0_amplitude_bits', 6, 'How many bits a block’s loudness takes.');
    b.number('Loudest', 'floor0_amplitude_offset', 8, 'The range of loudness, in decibels.', (v) => `${v} dB`);
    const count = b.number('Codebooks', 'floor0_number_of_books', 4, 'How many codebooks the curve can use. It’s stored less 1.', (v) => n(v + 1)) + 1;
    for (let i = 0; i < count; i++) checkBook(b.number('Codebook', 'floor0_book_list', 8, 'One the curve can use, by its number.'), where);
    return `A filter of ${plural(order, 'number')}`;
}

/** The loudness curve as straight lines between points, which every encoder since has used. */
function floor1(b: PackedBits, checkBook: (book: number, where: string) => void, where: string, warn: Warn): string {
    const count = b.number('Parts', 'floor1_partitions', 5, 'How many groups the curve’s points are in.');
    const classes: number[] = [];
    const from = b.at;
    for (let i = 0; i < count; i++) classes.push(b.read(4));
    b.note('Class of each part', 'floor1_partition_class_list', from, listText(classes, 31), 'Parts of one class have as many points, and use the same codebooks.');
    const sizes: number[] = [];
    for (let i = 0; i <= Math.max(-1, ...classes); i++)
        b.group(`Class ${i}`, undefined, 'How the parts of this class are packed.', () => {
            const size = b.number('Points', 'floor1_class_dimensions', 3, 'How many points each part has. It’s stored less 1.', (v) => n(v + 1)) + 1;
            sizes.push(size);
            const choices = 2 ** b.number('Codebooks to pick from', 'floor1_class_subclasses', 2, 'Each point can use one of these. It’s stored as a power of 2.', (v) => n(2 ** v));
            if (choices > 1) checkBook(b.number('Codebook for picking', 'floor1_class_masterbooks', 8, 'Its codes say which of the ones below each point uses.'), where);
            for (let j = 0; j < choices; j++) {
                const book =
                    b.number('Codebook', 'floor1_subclass_books', 8, 'One for the points’ heights, by its number. It’s stored plus 1, and 0 is for points that are never sent.', (v) =>
                        v ? n(v - 1) : 'None'
                    ) - 1;
                if (book >= 0) checkBook(book, where);
            }
            return plural(size, 'point');
        });
    b.number('Step of loudness', 'floor1_multiplier', 2, 'How coarsely heights are stored: more steps are finer. It’s stored less 1.', (v) => `${[256, 128, 86, 64][v]} steps`);
    const bits = b.number('Bits per place', 'rangebits', 4, 'How many bits each point’s place takes.');
    const start = b.at;
    const places: number[] = [];
    for (const c of classes) for (let i = 0; i < sizes[c]; i++) places.push(b.read(bits));
    b.note('Places', 'floor1_X_list', start, listText(places, 64), `Where the points are, from low pitches to high. There’s also one at each end, 0 and ${n(2 ** bits)}, which isn’t stored.`);
    if (places.length + 2 > 65) warn(`${where} has ${places.length + 2} points, more than the 65 Vorbis allows: a player that doesn’t check would write past its table.`);
    if (new Set([0, 2 ** bits, ...places]).size !== places.length + 2) warn(`${where} has two points in one place, which Vorbis doesn’t allow: players refuse it.`);
    return `Lines between ${plural(places.length + 2, 'point')}`;
}

function residue(b: PackedBits, books: Book[], checkBook: (book: number, where: string) => void, where: string, warn: Warn): string {
    const type = b.number(
        'Type',
        'vorbis_residue_types',
        16,
        'How the values are put in order before they’re packed.',
        (v) => ['Values taken from all over a part', 'Values as they come', 'Values as they come, the channels taking turns'][v] ?? `Unknown (${v})`
    );
    if (type > 2) throw new Stop(`${where} is of a type Vorbis doesn’t have (${type}): players refuse it.`);
    const begin = b.number('From', 'residue_begin', 24, 'The first value that’s packed. Those before it are silent.');
    const end = b.number('To', 'residue_end', 24, 'Where the packed values end. Those from here on are silent.');
    b.number('Values per part', 'residue_partition_size', 24, 'The values are packed in parts of this size. It’s stored less 1.', (v) => n(v + 1));
    const classes = b.number('Classes', 'residue_classifications', 6, 'How many ways there are to pack a part, from silent to finest. It’s stored less 1.', (v) => n(v + 1)) + 1;
    const classbook = b.number('Codebook for classes', 'residue_classbook', 8, 'Its codes say which class each part is of.');
    checkBook(classbook, where);
    const book = books[classbook];
    if (book && classes ** book.dimensions > book.entries) warn(`${where} has more ways to pick its classes than codebook ${classbook} has codes: players refuse it.`);
    const passes: number[] = [];
    for (let i = 0; i < classes; i++) {
        const from = b.at;
        const low = b.read(3);
        const v = (b.read(1) ? b.read(5) * 8 : 0) + low;
        passes.push(v);
        const used = [0, 1, 2, 3, 4, 5, 6, 7].filter((j) => (v >> j) & 1).map((j) => j + 1);
        b.note(`Class ${i}: passes`, 'residue_cascade', from, used.length ? used.join(', ') : 'None: silent', 'Which of up to 8 passes this class’s parts have. Each pass makes the values finer.', v);
    }
    passes.forEach((v, i) => {
        for (let j = 0; j < 8; j++) {
            if (!((v >> j) & 1)) continue;
            const used = b.number(`Class ${i}, pass ${j + 1}: codebook`, 'residue_books', 8, 'The codebook this pass is packed with, by its number.');
            checkBook(used, where);
            if (books[used] && !books[used].values) warn(`${where} packs values with codebook ${used}, which has none: players refuse it.`);
        }
    });
    return `${plural(classes, 'class', 'classes')}, values ${n(begin)} to ${n(end)}`;
}

function mapping(b: PackedBits, channels: number, floors: number, residues: number, where: string, warn: Warn): string {
    const type = b.number('Type', undefined, 16, 'Always 0, the only one Vorbis has.');
    if (type) throw new Stop(`${where} is of a type Vorbis doesn’t have (${type}): players refuse it.`);
    const several = b.yes('Several groups', undefined, 'Whether the channels are in groups that are packed differently.');
    const groups = several ? b.number('Groups', 'vorbis_mapping_submaps', 4, 'How many. It’s stored less 1.', (v) => n(v + 1)) + 1 : 1;
    let pairs = 0;
    if (b.yes('Channels combined', undefined, 'Whether some channels were packed as pairs, which takes less room when they’re alike.')) {
        pairs = b.number('Pairs', 'vorbis_mapping_coupling_steps', 8, 'How many. It’s stored less 1.', (v) => n(v + 1)) + 1;
        const width = ilog(channels - 1);
        for (let i = 0; i < pairs; i++) {
            const from = b.at;
            const [one, two] = [b.read(width), b.read(width)];
            b.note(
                'Pair',
                'vorbis_mapping_magnitude, vorbis_mapping_angle',
                from,
                `Channels ${one} and ${two}`,
                'The first holds the louder of the two at each pitch, and the second how the other differs.'
            );
            if (one === two || one >= channels || two >= channels)
                warn(`${where} pairs channel ${one} with ${two}, which ${one === two ? 'is itself' : `isn’t among its ${n(channels)}`}: a player that doesn’t check would write past its memory.`);
        }
    }
    if (b.number('Reserved', undefined, 2, 'Always 0.')) warn(`${where} uses bits that are reserved: players refuse it.`);
    if (groups > 1)
        for (let i = 0; i < channels; i++)
            if (b.number(`Channel ${i}: group`, 'vorbis_mapping_mux', 4, 'Which group the channel is in.') >= groups)
                warn(`${where} puts channel ${i} in a group that isn’t there: players refuse it.`);
    for (let i = 0; i < groups; i++) {
        const group = groups > 1 ? `Group ${i}: ` : '';
        const label = (s: string) => (group ? group + s.toLowerCase() : s);
        b.number(label('Not used'), undefined, 8, 'Left over from an idea that Vorbis never took up. Players pass over it.');
        const floor = b.number(label('Floor'), 'vorbis_mapping_submap_floor', 8, 'Which of the floors above gives the loudness.');
        const rest = b.number(label('Residue'), 'vorbis_mapping_submap_residue', 8, 'Which of the residues above gives the detail.');
        if (floor >= floors || rest >= residues) warn(`${where} uses ${floor >= floors ? `floor ${floor}` : `residue ${rest}`}, which isn’t there: players refuse it.`);
    }
    return pairs ? `${plural(pairs, 'pair')} of channels combined` : 'Each channel by itself';
}

/** The setup header from bit `from`, past its type and its codec's name. */
export function vorbisSetup(data: Uint8Array, from: number, channels: number, warn: Warn, quiet: boolean): VorbisSetup {
    const b = new PackedBits(data, from, true, quiet);
    const books: Book[] = [];
    const modes: boolean[] = [];
    let count = 0;
    /** What's wrong is often wrong everywhere: each is said once. */
    const said = new Set<string>();
    const tell = (message: string) => {
        if (!said.has(message) && said.size < 10) warn(message);
        said.add(message);
    };
    const checkBook = (book: number, where: string) => {
        if (book >= books.length) tell(`${where} uses codebook ${book}, but there are only ${plural(books.length, 'codebook')}: a player that doesn’t check would read past its list.`);
    };
    /** A list that starts with how many it has, stored less 1. */
    const list = (name: string, term: string, bits: number, note: string, each: (k: number) => void, one: string, many?: string): number => {
        let total = 0;
        b.group(name, undefined, note, () => {
            total = b.number('How many', term, bits, 'It’s stored less 1, so there’s always one.', (v) => n(v + 1)) + 1;
            for (let k = 0; k < total; k++) each(k);
            return plural(total, one, many);
        });
        return total;
    };
    try {
        count = list('Codebooks', 'vorbis_codebook_count', 8, 'The tables of codes that everything else is packed with.', (k) => codebook(b, k, books, tell), 'codebook');
        list(
            'Time transforms',
            'vorbis_time_count',
            6,
            'Room for something that Vorbis never took up. Players check that it’s empty.',
            () => {
                if (b.number('Placeholder', undefined, 16, 'Always 0.')) tell('The setup header’s placeholders for time transforms aren’t empty: players refuse it.');
            },
            'placeholder'
        );
        const floors = list(
            'Floors',
            'vorbis_floor_count',
            6,
            'How a block’s rough curve of loudness over pitch is stored.',
            (k) =>
                b.group(`Floor ${k}`, undefined, 'One way to store the curve, often one for short blocks and one for long.', () => {
                    const type = b.number('Type', 'vorbis_floor_types', 16, 'How the curve is described.', (v) => ['The shape of a filter', 'Lines between points'][v] ?? `Unknown (${v})`);
                    if (type > 1) throw new Stop(`Floor ${k} is of a type Vorbis doesn’t have (${type}): players refuse it.`);
                    return type ? floor1(b, checkBook, `Floor ${k}`, tell) : floor0(b, checkBook, `Floor ${k}`);
                }),
            'floor'
        );
        const residues = list(
            'Residues',
            'vorbis_residue_count',
            6,
            'How the detail is stored: what’s left of the sound once the floor’s curve is taken away.',
            (k) => b.group(`Residue ${k}`, undefined, 'One way to store the detail.', () => residue(b, books, checkBook, `Residue ${k}`, tell)),
            'residue'
        );
        const mappings = list(
            'Mappings',
            'vorbis_mapping_count',
            6,
            'Which floor and residue each channel uses, and which channels were combined.',
            (k) => b.group(`Mapping ${k}`, undefined, 'One way to put the parts together.', () => mapping(b, channels, floors, residues, `Mapping ${k}`, tell)),
            'mapping'
        );
        list(
            'Modes',
            'vorbis_mode_count',
            6,
            'The kinds of block. Each packet of sound starts by saying which it is.',
            (k) =>
                b.group(`Mode ${k}`, undefined, 'One kind of block.', () => {
                    const long = b.number('Block size', 'vorbis_mode_blockflag', 1, 'Which of the two sizes in the identification header.', (v) => (v ? 'Long' : 'Short')) === 1;
                    modes.push(long);
                    const window = b.number('Window', 'vorbis_mode_windowtype', 16, 'How blocks fade into each other. Always 0, the only way there is.');
                    const transform = b.number('Transform', 'vorbis_mode_transformtype', 16, 'How pitches are turned back into sound. Always 0, the only way there is (MDCT).');
                    const used = b.number('Mapping', 'vorbis_mode_mapping', 8, 'Which of the mappings above it uses.');
                    if (window || transform) tell(`Mode ${k} asks for something Vorbis doesn’t have: players refuse it.`);
                    if (used >= mappings) tell(`Mode ${k} uses mapping ${used}, which isn’t there: players refuse it.`);
                    return `${long ? 'Long' : 'Short'} blocks`;
                }),
            'mode'
        );
        if (!b.number('End mark', undefined, 1, 'Always 1: a check that everything before it was read right.', (v) => (v ? 'Present' : 'Missing')))
            tell('The setup header has no end mark, so players refuse it.');
        b.rest('Left over', 'Data after the end mark, which players pass over.');
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        tell(e.message);
        modes.length = 0;
        b.rest('Not read', `The rest can’t be made out: ${bytesLabel(data.length - ((b.at + 7) >> 3))}.`);
    }
    return { books: count || books.length, modes, fields: b.fields };
}
