import { bytesLabel, field } from '../../core/bytes';
import { glimpse, n, notBrokenDown, plural, type BitPart, type Budget } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { BigReader } from '../../core/big-reader';
import { readGenericHeader, readHalftoneHeader, readRefinementHeader, readRegion, readSymbolHeader, readTextHeader, usualAdaptive, type Adaptive } from './decode';
import { readTableLines } from './huffman';
import type { Layout, Segment } from './segments';

/** A JBIG2 file's parts as fields, in T.88's terms: what each segment's header says, and the coded data after it. */

/** Each kind of segment (section 7.3): its name, and what it's for. */
export const KINDS: Record<number, [string, string]> = {
    0: ['Symbol dictionary', 'Small pictures, usually letters, each stored once however often it’s on the page.'],
    4: ['Text region, kept aside', 'Symbols put in their places. It isn’t drawn: a later segment changes it first.'],
    6: ['Text region', 'Symbols put in their places on the page.'],
    7: ['Text region, lossless', 'Symbols put in their places on the page, exactly as they were.'],
    16: ['Pattern dictionary', 'The dot patterns a halftone is made of, from white to black.'],
    20: ['Halftone region, kept aside', 'A photo in patterns of dots. It isn’t drawn: a later segment changes it first.'],
    22: ['Halftone region', 'A photo in patterns of dots, one from the dictionary for each place on a grid.'],
    23: ['Halftone region, lossless', 'A photo in patterns of dots, one from the dictionary for each place on a grid, exactly as it was.'],
    36: ['Generic region, kept aside', 'A picture coded pixel by pixel. It isn’t drawn: a later segment changes it first.'],
    38: ['Generic region', 'Part of the page coded pixel by pixel: whatever isn’t text or a photo.'],
    39: ['Generic region, lossless', 'Part of the page coded pixel by pixel, exactly as it was.'],
    40: ['Refinement region, kept aside', 'Changes to what an earlier segment made. It isn’t drawn: a later segment changes it first.'],
    42: ['Refinement region', 'Changes to what’s on the page, or to what an earlier segment kept aside.'],
    43: ['Refinement region, lossless', 'Changes that bring what’s on the page to exactly what it was.'],
    48: ['Page information', 'The page’s size, and what it starts as.'],
    49: ['End of page', 'Nothing more is drawn on the page.'],
    50: ['End of stripe', 'Nothing more is drawn above this row, so a printer can go ahead with it.'],
    51: ['End of file', 'The last segment.'],
    52: ['Profiles', 'Which sets of limits the file keeps to.'],
    53: ['Code table', 'A Huffman table of the file’s own, for use in place of the standard ones.'],
    62: ['Extension', 'Data that isn’t part of the picture, such as a comment.'],
};
export const kindOf = (type: number): string => KINDS[type]?.[0] ?? `Unknown kind (${type})`;

const OPERATORS: Record<number, string> = {
    0: 'Black where either is (OR)',
    1: 'Black where both are (AND)',
    2: 'Black where they differ (XOR)',
    3: 'Black where they’re alike (XNOR)',
    4: 'In place of what’s there (REPLACE)',
};
const PIXEL = { 0: 'White', 1: 'Black' };
const NUMBERED = { 0: '0', 1: '1' };
const YES_NO = { 0: 'No', 1: 'Yes' };
const CODING = { 0: 'Arithmetic', 1: 'Huffman' };

const table = (names: (string | null)[]) => Object.fromEntries(names.flatMap((name, i) => (name ? [[i, name]] : [])));
const OWN = 'The file’s own';

/** A file's header (section D.4). */
export function headerFields(d: Uint8Array, layout: Layout): Field[] {
    const r = new BigReader(d, 0);
    r.bytes('Signature', 'File header ID string', 8, '97 “JB2”, then CR LF, Ctrl-Z, LF: a copy made as text would spoil them.');
    r.bits('Flags', 'File header flags', 1, [
        [
            0,
            1,
            'Order',
            'Sequential',
            'Whether each segment’s data comes after its header, or all the headers come first.',
            { 0: 'Headers first (random access)', 1: 'One after another (sequential)' },
        ],
        [1, 1, 'Page count unknown', undefined, undefined, YES_NO],
        [2, 1, 'Extended templates', undefined, 'Uses the 12 movable pixels a later edition of the standard added.', YES_NO],
        [3, 1, 'Color', undefined, 'Has colored regions, which a later edition of the standard added.', YES_NO],
    ]);
    if (layout.pages !== null) r.u32('Pages', 'Number of pages');
    return r.fields;
}

/** A segment's header (section 7.2). */
function segmentHeader(s: Segment): Field[] {
    const r = new BigReader(s.source, s.at);
    r.u32('Number', 'Segment number', { note: 'Other segments refer to it by this.' });
    r.bits(
        'Kind',
        'Segment header flags',
        1,
        [
            [0, 6, 'Kind', 'Segment type', undefined, (v) => kindOf(v)],
            [6, 1, 'Long page number', 'Page association field size', 'The page’s number takes 4 bytes, not 1.', YES_NO],
            [7, 1, 'Only its extensions need it', 'Deferred non-retain', 'Nothing later needs it but extension segments about it.', YES_NO],
        ],
        undefined,
        (v) => kindOf(v & 63)
    );
    const refs = s.refs.length;
    if (s.countLength === 1) {
        r.bits(
            'Segments it needs',
            'Referred-to segment count and retention flags',
            1,
            [
                [5, 3, 'Count', undefined],
                ...Array.from({ length: refs + 1 }, (_, i): BitPart => [
                    i,
                    1,
                    i ? `Segment ${n(s.refs[i - 1])} needed later` : 'Needed later',
                    'Retain bit',
                    i ? undefined : 'Whether any segment after this needs it: if not, a reader can forget it.',
                    YES_NO,
                ]),
            ],
            'How many earlier segments it builds on, and which are still needed after.',
            (v) => n(v >> 5)
        );
    } else {
        r.u32('Segments it needs', 'Referred-to segment count', { note: 'How many earlier segments it builds on, in the long form (the top 3 bits are set).', show: (v) => n(v & 0x1fffffff) });
        r.bytes('Which are needed later', 'Retention flags', s.countLength - 4, 'A bit for this segment and for each it needs: whether any after it needs it too.');
    }
    if (refs) r.push(field('Their numbers', r.at, refs * s.refSize, glimpse(s.refs.slice(0, 50).map(n).join('; '), 120), undefined, 'Referred-to segment numbers'));
    r.at += refs * s.refSize;
    const page = (v: number) => (v ? `Page ${n(v)}` : 'No one page’s');
    if (s.pageSize === 4) r.u32('Page', 'Segment page association', { show: page });
    else r.u8('Page', 'Segment page association', { show: page });
    r.u32('Data length', 'Segment data length', { show: (v) => (v === 0xffffffff ? 'Not known: an end mark ends it' : bytesLabel(v)) });
    return r.fields;
}

/** Where the movable pixels are, each two signed bytes. */
function adaptiveFields(r: BigReader, name: string, term: string, pixels: Adaptive[], usual: Adaptive[]): void {
    if (!pixels.length) return;
    r.group(
        name,
        term,
        () => {
            for (const [i, [x, y]] of pixels.entries()) {
                r.push(field(`Pixel ${i + 1}`, r.at, 2, `${x}, ${y}`, undefined, 'AT'));
                r.at += 2;
            }
            return pixels.every(([x, y], i) => x === usual[i]?.[0] && y === usual[i]?.[1]) ? 'In their usual places' : pixels.map(([x, y]) => `${x}, ${y}`).join('; ');
        },
        'The pixels each one is guessed from can include some the file picks, such as one a halftone’s step away. Across and down from the pixel being read.'
    );
}
const USUAL_REFINEMENT: Adaptive[] = [
    [-1, -1],
    [-1, -1],
];

function regionFields(r: BigReader): void {
    r.group('Region', 'Region segment information field', () => {
        const { width, height, x, y } = readRegion(r.data, r.at);
        r.u32('Width', 'Region segment bitmap width');
        r.u32('Height', 'Region segment bitmap height');
        r.i32('Left', 'Region segment bitmap X location', { note: 'Where it goes on the page.' });
        r.i32('Top', 'Region segment bitmap Y location');
        r.bits(
            'Drawn as',
            'Region segment flags',
            1,
            [[0, 3, 'Drawn as', 'External combination operator', 'How its pixels are put over those already there.', OPERATORS]],
            undefined,
            (v) => OPERATORS[v & 7] ?? `Unknown (${v & 7})`
        );
        return `${n(width)} × ${n(height)} at ${n(x)}, ${n(y)}`;
    });
}

const TEMPLATE_NOTE = 'Which pixels above and to the left each one is guessed from: template 0 looks at the most.';

/** What a segment's data says before the coded part; the value for the whole. */
function bodyFields(r: BigReader, s: Segment, budget: Budget): string | undefined {
    const d = s.source;
    const at = s.bodyAt;
    const end = at + s.bodyLength;
    switch (s.type) {
        case 0: {
            const h = readSymbolHeader(d, at);
            if (h.dataAt > end) return undefined;
            r.bits('Flags', 'Symbol dictionary flags', 2, [
                [0, 1, 'Coding', 'SDHUFF', undefined, CODING],
                [1, 1, 'Made from other symbols', 'SDREFAGG', 'Each symbol is others put together, or another one with changes.', YES_NO],
                ...(h.huffman
                    ? ([
                          [2, 2, 'Table for heights', 'SDHUFFDH', undefined, table(['B.4', 'B.5', null, OWN])],
                          [4, 2, 'Table for widths', 'SDHUFFDW', undefined, table(['B.2', 'B.3', null, OWN])],
                          [6, 1, 'Table for sizes', 'SDHUFFBMSIZE', undefined, table(['B.1', OWN])],
                          [7, 1, 'Table for counts', 'SDHUFFAGGINST', undefined, table(['B.1', OWN])],
                      ] satisfies BitPart[])
                    : []),
                [8, 1, 'Goes on from the last', 'Bitmap coding context used', 'The coder starts with what it learned in the dictionary before.', YES_NO],
                [9, 1, 'Kept for the next', 'Bitmap coding context retained', 'What the coder learned is for another dictionary to start with.', YES_NO],
                [10, 2, 'Template', 'SDTEMPLATE', TEMPLATE_NOTE],
                [12, 1, 'Template for changes', 'SDRTEMPLATE', undefined, NUMBERED],
            ]);
            adaptiveFields(r, 'Movable pixels', 'Symbol dictionary AT flags', h.adaptive, usualAdaptive(h.template));
            adaptiveFields(r, 'Movable pixels for changes', 'Symbol dictionary refinement AT flags', h.refinement, USUAL_REFINEMENT);
            r.u32('Symbols it gives', 'SDNUMEXSYMS', { note: 'How many others can use, of its own and those it had from other dictionaries.' });
            r.u32('New symbols', 'SDNUMNEWSYMS');
            return plural(h.defined, 'new symbol');
        }
        case 4:
        case 6:
        case 7: {
            regionFields(r);
            const h = readTextHeader(d, r.at);
            if (h.dataAt > end) return undefined;
            r.bits('Flags', 'Text region segment flags', 2, [
                [0, 1, 'Coding', 'SBHUFF', undefined, CODING],
                [1, 1, 'Symbols can have changes', 'SBREFINE', undefined, YES_NO],
                [2, 2, 'Strip height', 'LOGSBSTRIPS', 'The text is laid out in strips this high.', (v) => plural(1 << v, 'pixel')],
                [4, 2, 'Placed by', 'REFCORNER', 'Which corner of a symbol its place is for.', { 0: 'Bottom left', 1: 'Top left', 2: 'Bottom right', 3: 'Top right' }],
                [6, 1, 'Direction', 'TRANSPOSED', undefined, { 0: 'Across', 1: 'Down' }],
                [7, 2, 'Symbols drawn as', 'SBCOMBOP', undefined, OPERATORS],
                [9, 1, 'Starts as', 'SBDEFPIXEL', undefined, PIXEL],
                [10, 5, 'Extra gap', 'SBDSOFFSET', 'Added to the space between symbols.', (v) => plural((v << 27) >> 27, 'pixel')],
                [15, 1, 'Template for changes', 'SBRTEMPLATE', undefined, NUMBERED],
            ]);
            if (h.huffman) {
                const sizes = table(['B.14', 'B.15', null, OWN]);
                r.bits(
                    'Huffman tables',
                    'Text region segment Huffman flags',
                    2,
                    [
                        [0, 2, 'For each strip’s start', 'SBHUFFFS', undefined, table(['B.6', 'B.7', null, OWN])],
                        [2, 2, 'For gaps', 'SBHUFFDS', undefined, table(['B.8', 'B.9', 'B.10', OWN])],
                        [4, 2, 'For strips', 'SBHUFFDT', undefined, table(['B.11', 'B.12', 'B.13', OWN])],
                        [6, 2, 'For changes in width', 'SBHUFFRDW', undefined, sizes],
                        [8, 2, 'For changes in height', 'SBHUFFRDH', undefined, sizes],
                        [10, 2, 'For moves across', 'SBHUFFRDX', undefined, sizes],
                        [12, 2, 'For moves down', 'SBHUFFRDY', undefined, sizes],
                        [14, 1, 'For sizes', 'SBHUFFRSIZE', undefined, table(['B.1', OWN])],
                    ],
                    'Which table each kind of number is coded with: one of the standard’s, or the file’s own.'
                );
            }
            adaptiveFields(r, 'Movable pixels for changes', 'Text region refinement AT flags', h.refinement, USUAL_REFINEMENT);
            r.u32('Symbols placed', 'SBNUMINSTANCES');
            return `${plural(h.instances, 'symbol')} placed`;
        }
        case 16: {
            if (s.bodyLength < 7) return undefined;
            r.bits('Flags', 'Pattern dictionary flags', 1, [
                [0, 1, 'Coding', 'HDMMR', undefined, { 0: 'Arithmetic', 1: 'As a fax (MMR)' }],
                [1, 2, 'Template', 'HDTEMPLATE', TEMPLATE_NOTE],
            ]);
            const width = r.u8('Pattern width', 'HDPW');
            const height = r.u8('Pattern height', 'HDPH');
            const last = r.u32('Last pattern', 'GRAYMAX', { note: 'They’re numbered from 0.' });
            return `${plural(last + 1, 'pattern')} of ${width} × ${height}`;
        }
        case 20:
        case 22:
        case 23: {
            regionFields(r);
            const h = readHalftoneHeader(d, r.at);
            if (h.dataAt > end) return undefined;
            r.bits('Flags', 'Halftone region segment flags', 1, [
                [0, 1, 'Coding', 'HMMR', undefined, { 0: 'Arithmetic', 1: 'As a fax (MMR)' }],
                [1, 2, 'Template', 'HTEMPLATE', TEMPLATE_NOTE],
                [3, 1, 'Leaves out places off the edge', 'HENABLESKIP', undefined, YES_NO],
                [4, 3, 'Patterns drawn as', 'HCOMBOP', undefined, OPERATORS],
                [7, 1, 'Starts as', 'HDEFPIXEL', undefined, PIXEL],
            ]);
            const part = { note: 'In 256ths of a pixel.', show: (v: number) => plural(v / 256, 'pixel') };
            r.u32('Grid width', 'HGW', { note: 'How many patterns go across.' });
            r.u32('Grid height', 'HGH');
            r.i32('Grid’s left', 'HGX', part);
            r.i32('Grid’s top', 'HGY', part);
            r.u16('Step across', 'HRX', {
                ...part,
                note: 'The grid can be at a slant, as a printer’s screen is: this far across for each pattern, and the next number the other way. In 256ths of a pixel.',
            });
            r.u16('Step down', 'HRY', part);
            return `${n(h.across)} × ${n(h.down)} patterns`;
        }
        case 36:
        case 38:
        case 39: {
            regionFields(r);
            const h = readGenericHeader(d, r.at);
            if (h.dataAt > end) return undefined;
            r.bits('Flags', 'Generic region segment flags', 1, [
                [0, 1, 'Coding', 'MMR', undefined, { 0: 'Arithmetic', 1: 'As a fax (MMR)' }],
                [1, 2, 'Template', 'GBTEMPLATE', TEMPLATE_NOTE],
                [3, 1, 'Marks repeated rows', 'TPGDON', 'A row the same as the one above takes next to nothing.', YES_NO],
                [4, 1, 'Extended template', 'EXTTEMPLATE', 'Has 12 movable pixels: from a later edition of the standard.', YES_NO],
            ]);
            if (!h.extended) adaptiveFields(r, 'Movable pixels', 'Generic region segment AT flags', h.adaptive, usualAdaptive(h.template));
            return h.mmr ? 'Coded as a fax' : undefined;
        }
        case 40:
        case 42:
        case 43: {
            regionFields(r);
            const h = readRefinementHeader(d, r.at);
            if (h.dataAt > end) return undefined;
            r.bits('Flags', 'Generic refinement region segment flags', 1, [
                [0, 1, 'Template', 'GRTEMPLATE', 'Which pixels, old and new, each one is guessed from.', NUMBERED],
                [1, 1, 'Marks unchanged rows', 'TPGRON', undefined, YES_NO],
            ]);
            adaptiveFields(r, 'Movable pixels', 'Generic refinement region segment AT flags', h.adaptive, USUAL_REFINEMENT);
            return undefined;
        }
        case 48: {
            if (s.bodyLength < 19) return undefined;
            const meters = { show: (v: number) => (v ? `${n(v)} pixels per meter (${n(Math.round(v * 0.0254))} per inch)` : 'Not given') };
            const width = r.u32('Width', 'Page bitmap width');
            const height = r.u32('Height', 'Page bitmap height', { show: (v) => (v === 0xffffffff ? 'Not known yet: its stripes say' : n(v)) });
            r.u32('Resolution across', 'Page X resolution', meters);
            r.u32('Resolution down', 'Page Y resolution', meters);
            r.bits('Flags', 'Page segment flags', 1, [
                [0, 1, 'Ends up lossless', undefined, 'The file holds all of the page as it was scanned.', YES_NO],
                [1, 1, 'Can have refinements', undefined, undefined, YES_NO],
                [2, 1, 'Starts as', 'Page default pixel value', undefined, PIXEL],
                [3, 2, 'Regions drawn as', 'Page default combination operator', undefined, OPERATORS],
                [5, 1, 'Keeps regions aside', 'Page requires auxiliary buffers', undefined, YES_NO],
                [6, 1, 'Regions can be drawn otherwise', 'Page combination operator overridden', undefined, YES_NO],
            ]);
            r.bits('Stripes', 'Page striping information', 2, [
                [0, 15, 'Most rows in a stripe', 'Maximum stripe size'],
                [15, 1, 'In stripes', 'Page is striped', 'The page is coded a stripe at a time.', YES_NO],
            ]);
            return `${n(width)} × ${height === 0xffffffff ? 'unknown height' : n(height)}`;
        }
        case 50:
            return s.bodyLength < 4 ? undefined : `Row ${n(r.u32('Last row', 'Y coordinate', { note: 'The last row of the stripe.' }))}`;
        case 52: {
            if (s.bodyLength < 4) return undefined;
            const count = r.u32('Count', 'Number of profiles');
            for (let i = 0; i < count && r.at + 4 <= end && budget.open; i++) {
                r.u32(`Profile ${i + 1}`, 'Profile identification number');
                budget.take(field('', 0, 0));
            }
            return plural(count, 'profile');
        }
        case 53: {
            if (s.bodyLength < 9) return undefined;
            r.bits('Flags', 'Code table flags', 1, [
                [0, 1, 'Has an “end” code', 'HTOOB', 'One of its codes stands for no number at all: the end of a list.', YES_NO],
                [1, 3, 'Bits for a code’s length', 'HTPS', undefined, (v) => n(v + 1)],
                [4, 3, 'Bits for a range’s size', 'HTRS', undefined, (v) => n(v + 1)],
            ]);
            r.i32('Lowest number', 'HTLOW');
            r.i32('Highest number', 'HTHIGH', { note: 'One past the last that has a range of its own.' });
            try {
                const { lines, starts, end: stop } = readTableLines(d, at, end);
                lines.forEach((line, i) => {
                    if (!budget.open) return;
                    // A line isn't whole bytes: it's shown on those its bits are in.
                    const [from, to] = [starts[i] >> 3, Math.ceil((starts[i + 1] ?? stop) / 8)];
                    const numbers =
                        line.kind === 'none'
                            ? 'The end of a list'
                            : line.kind === 'lower'
                              ? `${n(line.low)} and lower`
                              : line.range === 32
                                ? `${n(line.low)} and higher`
                                : line.range
                                  ? `${n(line.low)} to ${n(line.low + 2 ** line.range - 1)}`
                                  : n(line.low);
                    const f = r.push(
                        field(
                            numbers,
                            from,
                            to - from,
                            line.prefix ? `${plural(line.prefix, 'bit')}${line.range ? `, then ${line.range} for which one` : ''}` : 'Not used',
                            i ? undefined : 'How long its code is. Codes of the same length are given out in order.',
                            'Table line'
                        )
                    );
                    budget.take(f);
                });
                r.at = Math.ceil(stop / 8);
                return plural(lines.length, 'line');
            } catch {
                return undefined;
            }
        }
        case 62: {
            if (s.bodyLength < 4) return undefined;
            const kind = r.bits(
                'Kind',
                'Extension type',
                4,
                [
                    [0, 29, 'Number', undefined, undefined, { 0: 'Comment, a byte per letter', 2: 'Comment, two bytes per letter' }],
                    [29, 1, 'The standard’s own', 'Reserved', undefined, YES_NO],
                    [30, 1, 'Goes with its segments', 'Dependent', 'A change to the segments it refers to spoils it.', YES_NO],
                    [31, 1, 'Needed', 'Necessary', 'A reader that doesn’t know it can’t show the page right.', YES_NO],
                ],
                undefined,
                (v) => ({ 0x20000000: 'Comment', 0x20000002: 'Comment (Unicode)' })[v] ?? `Unknown (0x${v.toString(16)})`
            );
            if (kind !== 0x20000000 && kind !== 0x20000002) return undefined;
            const said: string[] = [];
            for (const { name, value, at: from, length } of readComment(s)) {
                r.push(field(glimpse(name) || '(no name)', from, length, value, undefined, 'Name, value'));
                r.at = from + length;
                said.push(name ? `${name}: ${value}` : value);
            }
            return glimpse(said.join('; '));
        }
    }
    return undefined;
}

/** A comment's names and values (sections 7.4.15.1 and 7.4.15.2): strings each ending in a 0, in Latin-1 or UTF-16. */
export function readComment(s: Segment): { name: string; value: string; at: number; length: number }[] {
    const end = s.bodyAt + s.bodyLength;
    const wide = s.source[s.bodyAt + 3] === 2;
    const step = wide ? 2 : 1;
    const decoder = new TextDecoder(wide ? 'utf-16be' : 'latin1');
    const out: { name: string; value: string; at: number; length: number }[] = [];
    let at = s.bodyAt + 4;
    const next = () => {
        const from = at;
        while (at + step <= end && (s.source[at] || (wide && s.source[at + 1]))) at += step;
        const text = decoder.decode(s.source.subarray(from, at));
        at = Math.min(at + step, end);
        return text;
    };
    while (at + step <= end && out.length < 1000) {
        const from = at;
        const name = next();
        // An empty name ends the list.
        if (!name) break;
        out.push({ name, value: next(), at: from, length: at - from });
    }
    return out;
}

/** A segment's data as a field, or null when it has none. */
function dataField(s: Segment, budget: Budget): { fields: Field[]; value: string | undefined } {
    const r = new BigReader(s.source, s.bodyAt);
    const end = s.bodyAt + s.bodyLength;
    if (!s.bodyLength) return { fields: [], value: undefined };
    const value = bodyFields(r, s, budget);
    const ending = s.unmeasured && !s.cut ? 6 : 0;
    const left = end - r.at - ending;
    const coded = s.type <= 43;
    if (left > 0) r.bytes(coded ? 'Coded data' : s.type === 53 || s.type === 62 ? 'Rest' : 'Data', undefined, left);
    if (ending) {
        r.bytes('End mark', undefined, 2, 'Ends data whose length the header didn’t give: 00 00 for fax coding, FF AC for arithmetic.');
        r.u32('Rows', 'Row count', { note: 'How many rows the region turned out to have.' });
    }
    return { fields: r.fields.filter((f) => f.offset < end).map((f) => (f.offset + f.length > end ? { ...f, length: end - f.offset, children: undefined } : f)), value };
}

/** Every segment as fields: each with its data, or the headers and then the data when that's how the file is laid out. */
export function segmentFields(layout: Layout, budget: Budget): Field[] {
    const out: Field[] = [];
    const title = (s: Segment) => `${kindOf(s.type)} (${n(s.number)})`;
    const note = (s: Segment) => KINDS[s.type]?.[1] ?? 'A kind of segment the standard doesn’t have.';
    const data: Field[] = [];
    for (const [i, s] of layout.segments.entries()) {
        if (!budget.open) {
            const at = layout.sequential ? s.at : s.at;
            const stop = layout.sequential ? layout.end : layout.segments[0].bodyAt;
            out.push(notBrokenDown(at, stop - at, plural(layout.segments.length - i, 'more segment')));
            if (!layout.sequential && layout.end > s.bodyAt) data.push(notBrokenDown(s.bodyAt, layout.end - s.bodyAt, 'the data of those'));
            break;
        }
        const header = segmentHeader(s);
        const { fields, value } = dataField(s, budget);
        const whole = (name: string, at: number, length: number, children: Field[], about?: string): Field => ({ ...field(name, at, length, value, about), children });
        let f: Field;
        if (layout.sequential) {
            f = whole(title(s), s.at, s.headerLength + s.bodyLength, [...header, ...fields], note(s));
            out.push(f);
        } else {
            f = whole(title(s), s.at, s.headerLength, header, note(s));
            out.push(f);
            if (s.bodyLength) data.push(whole(`Data of ${title(s)}`, s.bodyAt, s.bodyLength, fields));
        }
        budget.take(...header, ...fields);
    }
    return [...out, ...data];
}
