import { bytesLabel, field, hex } from '../../core/bytes';
import type { Entry, Field, FormatParser, Preview } from '../../core/types';
import { decodable, decodeJpeg, isFrame, processOf, segmentsOf, ZIGZAG, type Segment } from './decode';
import { exifSummary, readExif, whereTaken, type Tiff } from '../tiff/ifd';
import { append, maxOf } from '../../core/math';
import { readSamsungTrailer } from './samsung';

/**
 * JPEG pictures (ITU T.81, with JFIF or EXIF around them). A string of
 * segments, each a marker (0xFF and a code) and, for most, a big-endian
 * length that counts itself: tables (DQT, DHT), the frame header (SOF), and
 * application segments (APPn) that carry EXIF, XMP, ICC profiles and the like.
 * Each scan (SOS) is followed by its Huffman-coded data, which runs to the next
 * marker; a 0xFF in it is followed by a stuffed 0x00. Progressive pictures have
 * several scans, each adding detail to the last.
 *
 * Fields are named as T.81's Annex B names them (Lq, Pq, Tq, Ns, Ss…); JFIF's as
 * the JFIF 1.02 specification does (Xdensity, Xthumbnail); the ICC profile's
 * segment as ICC.1's Annex B; Adobe's APP14 as its Technical Note 5116 and
 * libjpeg's jdmarker.c describe it (facts only); EXIF's as Exif 2.32 does.
 */

/** Each marker's code, its name in words, and what its segment is for. */
const MARKERS: Record<number, [string, string, string]> = {
    0xc4: ['DHT', 'Huffman tables', 'Huffman tables: which bit patterns stand for which values in the coded data.'],
    0xc8: ['JPG', 'Reserved', 'A marker T.81 keeps for JPEG extensions.'],
    0xcc: ['DAC', 'Arithmetic coding conditioning', 'Settings for arithmetic coding, which some pictures use instead of Huffman coding.'],
    0xd8: ['SOI', 'Start of image', 'Every JPEG starts with this marker.'],
    0xd9: ['EOI', 'End of image', 'Every JPEG ends with this marker.'],
    0xda: ['SOS', 'Scan header', 'Which components the coded data after it holds, and which tables decode them.'],
    0xdb: ['DQT', 'Quantization tables', 'How much each of a block’s 64 frequencies was divided down: the larger the number, the more detail was thrown away.'],
    0xdc: ['DNL', 'Number of lines', 'The picture’s height, for a picture whose frame header gave 0.'],
    0xdd: ['DRI', 'Restart interval', 'How often the coded data has a restart marker, so damage in one part doesn’t spoil the rest.'],
    0xde: ['DHP', 'Hierarchical progression', 'The size and sampling of the whole picture, when it’s stored at several resolutions.'],
    0xdf: ['EXP', 'Expand reference components', 'Whether the next frame doubles the size of the one before, across or down.'],
    0xfe: ['COM', 'Comment', 'Text about the picture, which isn’t drawn.'],
    0x01: ['TEM', 'Temporary', 'A marker T.81 keeps for arithmetic coding’s private use.'],
};

/** The marker's code, its name in words, and what its segment is for. */
function markerName(m: number): [string, string, string] {
    if (MARKERS[m]) return MARKERS[m];
    if (isFrame(m)) return [`SOF${m - 0xc0}`, 'Frame header', 'The picture’s size, its components (colors) and how each is sampled. Its marker says how the picture was coded.'];
    if (m >= 0xd0 && m <= 0xd7) return [`RST${m - 0xd0}`, 'Restart', 'A restart marker: the coded data starts over here.'];
    if (m >= 0xe0 && m <= 0xef) return [`APP${m - 0xe0}`, 'Application data', 'Data a program keeps in the file, named by an identifier at its start.'];
    if (m >= 0xf0 && m <= 0xfd) return [`JPG${m - 0xf0}`, 'Reserved', 'A marker T.81 keeps for JPEG extensions.'];
    return [`0x${hex(m, 2)}`, 'Reserved', 'A marker T.81 keeps for itself.'];
}

/** Each segment's length field's name in T.81 (and the specs that add segments). */
const LENGTHS: Record<number, string> = { 0xc4: 'Lh', 0xcc: 'La', 0xda: 'Ls', 0xdb: 'Lq', 0xdc: 'Ld', 0xdd: 'Lr', 0xde: 'Lf', 0xdf: 'Le', 0xfe: 'Lc' };
const lengthTerm = (m: number) => LENGTHS[m] ?? (isFrame(m) ? 'Lf' : m >= 0xe0 && m <= 0xef ? 'Lp' : 'Length');

/** Component names by their usual IDs (JFIF numbers them 1 to 3; Adobe's RGB uses letters). */
const COMPONENT_NAMES: Record<number, string> = { 1: 'Y', 2: 'Cb', 3: 'Cr', 4: 'I', 5: 'Q', 82: 'R', 71: 'G', 66: 'B' };

/** The IJG's luminance table at quality 50 (T.81 Annex K), in natural order: libjpeg scales it to make every quality. */
const IJG_LUMINANCE = [
    16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
    49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];

/** The quality libjpeg would have been given for this luminance table, when it looks like a scaled IJG one. */
function ijgQuality(table: number[]): number | null {
    // Quality 100 scales every value below 1, and libjpeg rounds them up.
    if (table.every((q) => q === 1)) return 100;
    const scales = table.map((q, i) => (q * 100) / IJG_LUMINANCE[i]);
    const mean = scales.reduce((a, b) => a + b, 0) / 64;
    // A table that isn't one scaled whole (a camera's own) has no IJG quality.
    const spread = scales.reduce((a, s) => a + Math.abs(s - mean), 0) / 64 / mean;
    if (spread > 0.15 && maxOf(table) > 1) return null;
    const quality = mean <= 100 ? (200 - mean) / 2 : 5000 / mean;
    return Math.max(1, Math.min(100, Math.round(quality)));
}

const ascii = (data: Uint8Array, at: number, length: number) => new TextDecoder('latin1').decode(data.subarray(at, at + Math.max(0, length)));
const n = (v: number) => v.toLocaleString('en-US');
const plural = (v: number, noun: string) => `${n(v)} ${noun}${v === 1 ? '' : 's'}`;
const byteHex = (v: number) => `0x${hex(v, 2)}`;
/** The most characters of a comment shown as its value. */
const SHOWN = 20_000;

/** A byte that packs two 4-bit fields, with each as a field of its own. */
function nibbles(data: Uint8Array, at: number, name: string, note: string, high: [string, string, string, string?], low: [string, string, string, string?]): Field {
    const v = data[at] ?? 0;
    return {
        name,
        offset: at,
        length: 1,
        value: `${high[1]}, ${/^[A-Z][a-z]/.test(low[1]) ? low[1][0].toLowerCase() + low[1].slice(1) : low[1]}`,
        note,
        term: `${high[0]}, ${low[0]}`,
        raw: byteHex(v),
        children: [field(high[2], at, 1, high[1], high[3], high[0], v >> 4), field(low[2], at, 1, low[1], low[3], low[0], v & 15)],
    };
}

const parser: FormatParser = {
    parse(data) {
        const u16 = (at: number) => (data[at] << 8) | data[at + 1];
        const { segments, end } = segmentsOf(data);
        if (segments[0]?.marker !== 0xd8) throw new Error('No start-of-image marker (FF D8).');
        const warnings: string[] = [];
        const fields: Field[] = [];
        const entries: Entry[] = [];
        const texts: { title: string; text: string }[] = [];
        let exif: Tiff | null = null;
        let frame: { marker: number; width: number; height: number; precision: number; components: { id: number; h: number; v: number }[] } | null = null;
        let luminance: number[] | null = null;
        let adobe: number | null = null;
        let scans = 0;

        for (const s of segments) {
            const [code, title, about] = markerName(s.marker);
            const p = s.body;
            const segmentEnd = s.offset + s.length;
            const size = segmentEnd - p;
            if (s.marker === 0xd8 || s.marker === 0xd9 || (s.marker >= 0xd0 && s.marker <= 0xd7) || s.marker === 0x01) {
                fields.push(field(title, s.offset, s.length, `FF ${hex(s.marker, 2)}`, about, code));
                continue;
            }
            // The marker (after any 0xFF fill) and the length.
            const markerAt = p - 4;
            const said = u16(markerAt + 2);
            if (said < 2) warnings.push(`The ${code} segment at byte ${n(s.offset)} says it takes ${said} bytes, fewer than its own length field's 2.`);
            else if (markerAt + 2 + said > data.length) warnings.push(`The ${code} segment at byte ${n(s.offset)} says it takes ${bytesLabel(said)}, which runs past the end of the file.`);
            const header: Field[] = [
                field('Marker', markerAt, 2, `${code} (${title})`, 'Every segment starts with a byte of 0xFF and a byte that says what it is.', code, `FF ${hex(s.marker, 2)}`),
                field('Length', markerAt + 2, 2, bytesLabel(said), 'How many bytes the segment takes, counting these two but not the marker.', lengthTerm(s.marker), said),
            ];
            if (markerAt > s.offset)
                header.unshift(field('Fill', s.offset, markerAt - s.offset, plural(markerAt - s.offset, 'byte'), 'Bytes of 0xFF before a marker, which T.81 allows any number of.', 'Fill bytes'));
            const segment = (name: string, children: Field[], value?: string, note = about): Field => ({
                name,
                offset: s.offset,
                length: s.length,
                value,
                note,
                term: code,
                children: [...header, ...children],
            });
            /** A part that would run past the segment's end, said once. */
            const overrun = (what: string) => warnings.push(`${what} in the ${code} segment at byte ${n(s.offset)} runs past the segment's end.`);

            if (s.marker === 0xdb) {
                const tables: Field[] = [];
                for (let at = p; at < segmentEnd;) {
                    const sixteen = data[at] >> 4;
                    const id = data[at] & 15;
                    const width = sixteen ? 2 : 1;
                    if (at + 1 + 64 * width > segmentEnd) {
                        overrun('A quantization table');
                        tables.push(field('Cut short', at, segmentEnd - at, bytesLabel(segmentEnd - at), 'Part of a table the segment ends before.'));
                        break;
                    }
                    if (sixteen > 1 || id > 3)
                        warnings.push(`A quantization table in the DQT segment at byte ${n(s.offset)} says its precision is ${sixteen} and its destination ${id}; T.81 allows 0 or 1, and 0 to 3.`);
                    const values = Array.from({ length: 64 }, (_, i) => (sixteen ? u16(at + 1 + i * 2) : data[at + 1 + i]));
                    if (id === 0 && !luminance) {
                        luminance = new Array(64);
                        values.forEach((v, i) => (luminance![ZIGZAG[i]] = v));
                    }
                    tables.push({
                        name: `Quantization table ${id}`,
                        offset: at,
                        length: 1 + 64 * width,
                        value: `${sixteen ? 16 : 8}-bit values`,
                        note: 'What each of a block’s 64 frequencies is divided by. The components the frame header gives this destination use it.',
                        children: [
                            nibbles(
                                data,
                                at,
                                'Precision and destination',
                                'Two 4-bit fields in one byte.',
                                ['Pq', sixteen ? '16-bit values' : '8-bit values', 'Precision', 'How many bits each value takes: 0 for 8, 1 for 16.'],
                                ['Tq', `Destination ${id}`, 'Destination', 'Which of the four places, 0 to 3, the table is kept in for the frame header to name.']
                            ),
                            // Eight rows of the zigzag order: Q0 (the DC value) to Q7, and so on.
                            ...Array.from({ length: 8 }, (_, row) =>
                                field(
                                    `Values ${row * 8} to ${row * 8 + 7}`,
                                    at + 1 + row * 8 * width,
                                    8 * width,
                                    values.slice(row * 8, row * 8 + 8).join(' '),
                                    row === 0 ? 'In zigzag order, from the coarsest frequency to the finest. The first, Q0, divides the DC coefficient: the block’s average.' : undefined,
                                    `Q${row * 8}–Q${row * 8 + 7}`
                                )
                            ),
                        ],
                    });
                    at += 1 + 64 * width;
                }
                fields.push(segment(title, tables, plural(tables.length, 'table')));
            } else if (s.marker === 0xc4) {
                const tables: Field[] = [];
                for (let at = p; at < segmentEnd;) {
                    if (at + 17 > segmentEnd) {
                        overrun('A Huffman table');
                        tables.push(field('Cut short', at, segmentEnd - at, bytesLabel(segmentEnd - at), 'Part of a table the segment ends before.'));
                        break;
                    }
                    const counts = data.subarray(at + 1, at + 17);
                    const total = counts.reduce((a, b) => a + b, 0);
                    const ac = data[at] >> 4;
                    const kind = ac ? 'AC' : 'DC';
                    if (at + 17 + total > segmentEnd) overrun(`The ${kind} Huffman table ${data[at] & 15}`);
                    tables.push({
                        name: `${kind} table ${data[at] & 15}`,
                        offset: at,
                        length: Math.min(17 + total, segmentEnd - at),
                        value: plural(total, 'code'),
                        note:
                            kind === 'DC'
                                ? 'Codes for DC coefficients: how much each block’s average differs from the last block’s.'
                                : 'Codes for AC coefficients: the rest of a block’s frequencies, as runs of zeros and the values between them.',
                        children: [
                            nibbles(
                                data,
                                at,
                                'Class and destination',
                                'Two 4-bit fields in one byte.',
                                ['Tc', ac ? 'AC' : 'DC (or lossless)', 'Class', '0 for DC coefficients (and lossless pictures), 1 for AC.'],
                                ['Th', `Destination ${data[at] & 15}`, 'Destination', 'Which of the four places, 0 to 3, the table is kept in for scans to name.']
                            ),
                            field(
                                'Code counts',
                                at + 1,
                                16,
                                Array.from(counts).join(' '),
                                'How many codes there are of each length, from 1 bit to 16. Codes are given out in order, shortest first.',
                                'L1–L16'
                            ),
                            ...symbolFields(data, at + 17, counts, kind, segmentEnd),
                        ],
                    });
                    at += 17 + total;
                }
                fields.push(segment(title, tables, tables.map((t) => t.name).join(', ')));
            } else if (isFrame(s.marker) || s.marker === 0xde) {
                const header = frameHeader(data, p, s.marker === 0xde, segmentEnd, overrun);
                if (s.marker !== 0xde && !frame) frame = { marker: s.marker, precision: data[p], height: u16(p + 1), width: u16(p + 3), components: header.components };
                const note = s.marker === 0xde ? about : `${about} This one’s: ${processOf(s.marker).toLowerCase()}.`;
                fields.push(segment(s.marker === 0xde ? title : `${title} (${processOf(s.marker).toLowerCase()})`, header.fields, `${u16(p + 3)} × ${u16(p + 1)}`, note));
            } else if (s.marker === 0xda) {
                scans++;
                const count = data[p];
                const q = p + 1 + count * 2;
                if (q + 3 > segmentEnd) overrun('The scan header’s fields');
                const [ss, se, ah, al] = [data[q], data[q + 1], data[q + 2] >> 4, data[q + 2] & 15];
                const names = Array.from({ length: count }, (_, i) => COMPONENT_NAMES[data[p + 1 + i * 2]] ?? String(data[p + 1 + i * 2]));
                const progressive = frame?.marker === 0xc2 || frame?.marker === 0xc6 || frame?.marker === 0xca || frame?.marker === 0xce;
                const what = !progressive ? names.join(', ') : `${names.join(', ')}: ${ss === 0 ? 'DC' : `AC ${ss}–${se}`}${ah ? `, refining bit ${al}` : al ? `, from bit ${al}` : ''}`;
                const children: Field[] = [
                    field('Components', p, 1, count, 'How many of the frame’s components this scan holds: 1 to 4.', 'Ns'),
                    ...Array.from({ length: count }, (_, i): Field => {
                        const at = p + 1 + i * 2;
                        return {
                            name: `Component ${names[i]}`,
                            offset: at,
                            length: 2,
                            value: `DC table ${data[at + 1] >> 4}, AC table ${data[at + 1] & 15}`,
                            children: [
                                field(
                                    'Component',
                                    at,
                                    1,
                                    `${data[at]}${COMPONENT_NAMES[data[at]] ? ` (${COMPONENT_NAMES[data[at]]})` : ''}`,
                                    'Which component, by its identifier in the frame header.',
                                    `Cs${i + 1}`,
                                    data[at]
                                ),
                                nibbles(
                                    data,
                                    at + 1,
                                    'Huffman tables',
                                    'Two 4-bit fields in one byte.',
                                    [`Td${i + 1}`, `DC table ${data[at + 1] >> 4}`, 'DC table', 'Which DHT destination decodes its DC coefficients.'],
                                    [`Ta${i + 1}`, `AC table ${data[at + 1] & 15}`, 'AC table', 'Which DHT destination decodes its AC coefficients.']
                                ),
                            ],
                        };
                    }),
                    field('First coefficient', q, 1, ss === 0 ? '0 (DC)' : ss, 'The first of the 64 coefficients, in zigzag order, the scan holds. 0 is DC.', 'Ss'),
                    field('Last coefficient', q + 1, 1, se, 'The last coefficient the scan holds: 63 in a sequential picture.', 'Se'),
                    nibbles(
                        data,
                        q + 2,
                        'Successive approximation',
                        'Two 4-bit fields in one byte. A progressive picture can send each coefficient’s bits over several scans, the top ones first.',
                        ['Ah', ah ? `Bit ${ah}` : '0 (first pass)', 'Last bit', 'The bit the previous scan of these coefficients stopped at; 0 for the first scan of them.'],
                        ['Al', `Bit ${al}`, 'This bit', 'The bit this scan stops at: coefficients are shifted right by this many bits.']
                    ),
                ];
                const scan = s.scan!;
                const coded = field(
                    'Coded data',
                    scan.offset,
                    scan.length,
                    bytesLabel(scan.length),
                    'The scan’s coefficients, Huffman-coded. Each 0xFF in it is followed by a stuffed 0x00, so it can’t be taken for a marker.',
                    'Entropy-coded data'
                );
                if (scan.restarts) coded.facts = [['Restart markers', n(scan.restarts)]];
                fields.push({
                    name: `Scan ${scans}`,
                    offset: s.offset,
                    length: s.length + scan.length,
                    value: what,
                    note: 'A scan header and the coded data after it.',
                    children: [segment(title, children, what), coded],
                });
            } else if (s.marker === 0xdd) {
                const ri = u16(p);
                fields.push(
                    segment(
                        title,
                        [
                            field(
                                'Interval',
                                p,
                                2,
                                ri ? `Every ${plural(ri, 'MCU')}` : '0 (no restarts)',
                                'How many MCUs (the blocks of every component that cover one spot) come between restart markers.',
                                'Ri',
                                ri
                            ),
                        ],
                        ri ? `Every ${plural(ri, 'MCU')}` : 'None'
                    )
                );
            } else if (s.marker === 0xcc) {
                const tables: Field[] = [];
                for (let at = p; at + 2 <= segmentEnd; at += 2) {
                    const ac = data[at] >> 4 === 1;
                    const cs = data[at + 1];
                    tables.push({
                        name: `${ac ? 'AC' : 'DC'} conditioning ${data[at] & 15}`,
                        offset: at,
                        length: 2,
                        value: ac ? `Kx ${cs}` : `L ${cs & 15}, U ${cs >> 4}`,
                        children: [
                            nibbles(
                                data,
                                at,
                                'Class and destination',
                                'Two 4-bit fields in one byte.',
                                ['Tc', ac ? 'AC' : 'DC (or lossless)', 'Class', '0 for DC coefficients (and lossless pictures), 1 for AC.'],
                                ['Tb', `Destination ${data[at] & 15}`, 'Destination', 'Which of the four places, 0 to 3, the settings are kept in.']
                            ),
                            field(
                                'Conditioning',
                                at + 1,
                                1,
                                cs,
                                ac ? 'Kx, 1 to 63: the coefficient that splits the AC coding contexts.' : 'L + 16 × U: the lower and upper bounds that sort DC differences into small and large.',
                                'Cs'
                            ),
                        ],
                    });
                }
                fields.push(segment(title, tables, tables.map((t) => t.name).join(', ')));
            } else if (s.marker === 0xdf) {
                const [eh, ev] = [data[p] >> 4, data[p] & 15];
                const value = eh || ev ? `Expand ${[eh && 'horizontally', ev && 'vertically'].filter(Boolean).join(' and ')}` : 'No expansion';
                fields.push(
                    segment(
                        title,
                        [
                            nibbles(
                                data,
                                p,
                                'Expansion',
                                'Two 4-bit fields in one byte.',
                                ['Eh', eh ? 'Across' : 'Not across', 'Across', '1 to double the reference components’ width for the next frame.'],
                                ['Ev', ev ? 'Down' : 'Not down', 'Down', '1 to double their height.']
                            ),
                        ],
                        value
                    )
                );
            } else if (s.marker === 0xdc) {
                fields.push(segment(title, [field('Lines', p, 2, plural(u16(p), 'line'), "The picture's height, which the frame header gave as 0.", 'NL', u16(p))], String(u16(p))));
            } else if (s.marker === 0xfe) {
                const text = new TextDecoder('latin1').decode(data.subarray(p, p + size)).replace(/\0+$/, '');
                texts.push({ title: 'Comment', text });
                fields.push(
                    segment(title, [field('Text', p, size, text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text, 'The comment’s bytes. T.81 doesn’t say what character set they’re in.', 'Cm')])
                );
            } else if (s.marker >= 0xe0 && s.marker <= 0xef) {
                const app = readApp(data, s, p, size, texts, entries, warnings);
                if (app.exif) exif ??= app.exif;
                if (app.adobe !== undefined) adobe = app.adobe;
                fields.push(segment(app.name, app.children, app.value, app.note ?? about));
            } else {
                fields.push(segment(title, [field('Data', p, size, bytesLabel(size))]));
            }
        }

        if (segments.at(-1)?.marker !== 0xd9) warnings.push('The file ends before the end-of-image marker (FF D9).');
        let formatEnd: number | undefined;
        // Samsung's phones end the file with a trailer of their own, found from the end.
        const samsung = end < data.length ? readSamsungTrailer(data, end) : null;
        if (samsung) {
            append(warnings, samsung.warnings);
            entries.push(...samsung.entries);
        }
        const afterEnd = samsung?.start ?? data.length;
        if (end < afterEnd) {
            // Other pictures can follow the main one (a phone's depth map, MPF's preview), or just padding.
            const trailing = data.subarray(end, afterEnd);
            const embedded: Field[] = [];
            for (let at = 0; at + 3 < trailing.length; at++) {
                if (trailing[at] !== 0xff || trailing[at + 1] !== 0xd8 || trailing[at + 2] !== 0xff) continue;
                const next = segmentsOf(trailing.subarray(at));
                if (next.segments.at(-1)?.marker !== 0xd9) continue;
                const picture = trailing.subarray(at, at + next.end);
                entries.push({ name: null, label: `picture ${entries.length + 2}`, offset: end + at, size: picture.length, data: picture });
                embedded.push(field(`Picture ${entries.length + 1}`, end + at, picture.length, bytesLabel(picture.length), 'Another JPEG after the main one.'));
                at += next.end - 1;
            }
            // More pictures account for what's after the main one; anything else gets the usual checks (before Samsung's
            // trailer, which the checks would take for more of the same, it's said here).
            // What's left of a longer JPEG that a shorter one was written over in place ends where that one did, with an
            // end-of-image marker, and has no start of its own (seen after Galaxy phones' photos).
            const leftover = trailing.length >= 2 && trailing.at(-2) === 0xff && trailing.at(-1) === 0xd9 && !hasStart(trailing);
            const about = leftover
                ? 'Not part of the JPEG. It ends with an end-of-image marker (FF D9) and has no start of its own: it looks like the end of another JPEG’s compressed data, such as an earlier, longer version of this picture that this one was written over.'
                : 'Not part of the JPEG.';
            if (!embedded.length && !samsung) formatEnd = end;
            else if (!embedded.length)
                warnings.push(
                    `${bytesLabel(trailing.length)} after the picture's end, before Samsung's trailer, aren't part of either${leftover ? ": they end like a JPEG (FF D9) with no start, as what's left of an earlier, longer version of the picture would" : ''}.`
                );
            fields.push(
                embedded.length
                    ? { name: 'After the picture', offset: end, length: trailing.length, children: embedded }
                    : field('After the picture', end, trailing.length, bytesLabel(trailing.length), about)
            );
        }
        if (samsung) fields.push(samsung.field);
        if (!frame) warnings.push("There's no frame header (SOF), so no size or picture.");

        let preview: Preview | undefined;
        if (frame && decodable(frame.marker)) {
            try {
                preview = { kind: 'picture', ...decodeJpeg(data, segments) };
            } catch (e) {
                warnings.push(`The picture couldn't be drawn: ${(e as Error).message}`);
            }
        } else if (frame) {
            warnings.push(`${processOf(frame.marker)} pictures aren't drawn here, only described.`);
        }
        const where = exif && whereTaken(exif);
        if (texts.length || where) {
            const items = [
                ...(preview ? [{ title: 'Picture', preview }] : []),
                ...texts.map((t) => ({ title: t.title, preview: { kind: 'text', text: t.text } as Preview })),
                ...(where ? [where] : []),
            ];
            preview = items.length === 1 ? items[0].preview : { kind: 'stack', items };
        }

        const summary: [string, string][] = [];
        if (frame) {
            summary.push(['Size', `${frame.width} × ${frame.height}`], ['Process', processOf(frame.marker)]);
            summary.push(['Color', colorOf(frame.components, adobe)]);
            if (frame.precision !== 8) summary.push(['Precision', `${frame.precision} bits`]);
        }
        if (scans > 1) summary.push(['Scans', String(scans)]);
        const quality = luminance && ijgQuality(luminance);
        if (quality) summary.push(['Quality', `About ${quality} (IJG scale)`]);
        if (exif) summary.push(...exifSummary(exif));
        warnings.push(...(exif?.warnings ?? []));

        return {
            title: `Picture (JPEG, ${frame ? processOf(frame.marker).toLowerCase() : 'no frame'})`,
            summary,
            fields,
            entries: entries.length ? entries : undefined,
            preview,
            end: formatEnd,
            warnings,
        };
    },
};

/** A Huffman table's symbols (Vi,j), a field for each code length that has any. */
function symbolFields(data: Uint8Array, at: number, counts: Uint8Array, kind: string, end: number): Field[] {
    const out: Field[] = [];
    for (let length = 1; length <= 16 && at < end; length++) {
        const count = Math.min(counts[length - 1], end - at);
        if (!count) continue;
        const symbols = Array.from(data.subarray(at, at + count), (b) => hex(b, 2));
        out.push(
            field(
                `${length}-bit codes`,
                at,
                count,
                symbols.length > 16 ? `${symbols.slice(0, 16).join(' ')} … (${count})` : symbols.join(' '),
                out.length
                    ? undefined
                    : kind === 'DC'
                      ? 'The values the codes of each length stand for, shortest codes first. A DC value is how many bits of difference follow the code.'
                      : 'The values the codes of each length stand for, shortest codes first. An AC value is a run of zeros (its high 4 bits) and how many bits the next coefficient takes (its low 4); 00 ends the block, F0 skips 16 zeros.',
                count === 1 ? `V${length},1` : `V${length},1–V${length},${count}`
            )
        );
        at += count;
    }
    return out;
}

/** A frame header (SOFn), or DHP, which has the same layout: the size and sampling of the whole picture, and each component's. */
function frameHeader(data: Uint8Array, p: number, dhp: boolean, end: number, overrun: (what: string) => void): { fields: Field[]; components: { id: number; h: number; v: number }[] } {
    const u16 = (at: number) => (data[at] << 8) | data[at + 1];
    const count = data[p + 5];
    if (p + 6 + count * 3 > end) overrun('The frame header’s components');
    const components = Array.from({ length: count }, (_, i) => ({ at: p + 6 + i * 3, id: data[p + 6 + i * 3], h: data[p + 7 + i * 3] >> 4, v: data[p + 7 + i * 3] & 15, tq: data[p + 8 + i * 3] }));
    const lines = u16(p + 1);
    return {
        components,
        fields: [
            field('Precision', p, 1, `${data[p]} bits per sample`, 'How many bits each sample takes before it’s coded: 8 for most pictures, 12 for some.', 'P', data[p]),
            field(
                'Height',
                p + 1,
                2,
                lines ? plural(lines, 'line') : '0 (given later)',
                lines ? 'How many lines (rows of pixels) high the picture is.' : 'The height, given later by a DNL segment.',
                'Y',
                lines
            ),
            field('Width', p + 3, 2, plural(u16(p + 3), 'pixel'), 'How many samples each line has: the picture’s width.', 'X', u16(p + 3)),
            field('Components', p + 5, 1, count, 'How many components (colors) the picture has: 1 for gray, 3 for color, 4 for CMYK.', 'Nf'),
            ...components.map((c, i): Field => ({
                name: `Component ${c.id}${COMPONENT_NAMES[c.id] ? ` (${COMPONENT_NAMES[c.id]})` : ''}`,
                offset: c.at,
                length: 3,
                value: `${c.h}×${c.v} sampling, quantization table ${c.tq}`,
                children: [
                    field(
                        'Identifier',
                        c.at,
                        1,
                        `${c.id}${COMPONENT_NAMES[c.id] ? ` (${COMPONENT_NAMES[c.id]})` : ''}`,
                        'The number scans name the component by. JFIF numbers Y, Cb and Cr 1 to 3.',
                        `C${i + 1}`,
                        c.id
                    ),
                    nibbles(
                        data,
                        c.at + 1,
                        'Sampling',
                        'Two 4-bit fields in one byte. A component sampled less than the most-sampled one has fewer pixels: 1×1 against Y’s 2×2 is the 4:2:0 of most photographs.',
                        [`H${i + 1}`, String(c.h), 'Across', 'How many of its samples, 1 to 4, there are across each MCU.'],
                        [`V${i + 1}`, String(c.v), 'Down', 'How many there are down each MCU.']
                    ),
                    field(
                        'Quantization table',
                        c.at + 2,
                        1,
                        `Table ${c.tq}`,
                        dhp ? 'Always 0 in a DHP segment.' : 'Which DQT destination, 0 to 3, the component’s blocks were divided by.',
                        `Tq${i + 1}`,
                        c.tq
                    ),
                ],
            })),
        ],
    };
}

/** An APPn segment's identifier (a NUL-terminated string at its start) and what's after it. */
function readApp(
    data: Uint8Array,
    s: Segment,
    p: number,
    size: number,
    texts: { title: string; text: string }[],
    entries: Entry[],
    warnings: string[]
): { name: string; value?: string; note?: string; children: Field[]; exif?: Tiff; adobe?: number } {
    const u16 = (at: number) => (data[at] << 8) | data[at + 1];
    let idEnd = p;
    while (idEnd < p + Math.min(size, 80) && data[idEnd] !== 0) idEnd++;
    const id = ascii(data, p, idEnd - p);
    const index = s.marker - 0xe0;
    const idField = field('Identifier', p, Math.min(idEnd + 1, p + size) - p, id, 'Text, ending in a NUL, that says whose data the segment holds.', 'Identifier');
    const rest = idEnd + 1;
    const restSize = p + size - rest;
    const raw = (name: string, note?: string) => ({ name, note, children: [idField, field('Data', rest, restSize, bytesLabel(restSize))] });

    if (index === 0 && id === 'JFIF') {
        const unit = data[rest + 2];
        const units = ['None: only the ratio means anything', 'Dots per inch', 'Dots per centimeter'][unit] ?? `${unit}: no unit JFIF defines`;
        const per = ['', ' dots per inch', ' dots per centimeter'][unit] ?? '';
        const [tw, th] = [data[rest + 7], data[rest + 8]];
        const version = `${data[rest]}.${String(data[rest + 1]).padStart(2, '0')}`;
        return {
            name: 'JFIF',
            value: version,
            note: 'Says the file follows JFIF, the usual way to keep a JPEG in a file: its colors are YCbCr, and how big its pixels are.',
            children: [
                idField,
                field('Version', rest, 2, version, 'Which version of JFIF the file follows: 1.02 is the last.', 'version', `${data[rest]} ${data[rest + 1]}`),
                field('Units', rest + 2, 1, `${unit} (${units})`, 'The unit the densities count pixels in.', 'units'),
                field('Horizontal density', rest + 3, 2, `${n(u16(rest + 3))}${per}`, 'How many pixels fit in a unit across.', 'Xdensity', u16(rest + 3)),
                field('Vertical density', rest + 5, 2, `${n(u16(rest + 5))}${per}`, 'How many pixels fit in a unit down.', 'Ydensity', u16(rest + 5)),
                field('Thumbnail width', rest + 7, 1, tw ? `${tw} pixels` : '0 (no thumbnail)', 'How wide the thumbnail after it is.', 'Xthumbnail', tw),
                field('Thumbnail height', rest + 8, 1, th ? `${th} pixels` : '0 (no thumbnail)', 'How high the thumbnail is.', 'Ythumbnail', th),
                ...(tw * th ? [field('Thumbnail', rest + 9, tw * th * 3, bytesLabel(tw * th * 3), 'The thumbnail’s pixels, uncompressed: red, green and blue, a byte each.', '(RGB)n')] : []),
            ],
        };
    }
    if (index === 0 && id === 'JFXX') {
        const code = data[rest];
        const kinds: Record<number, string> = { 0x10: 'JPEG thumbnail', 0x11: '1 byte per pixel thumbnail', 0x13: '3 bytes per pixel thumbnail' };
        if (code === 0x10 && restSize > 1) entries.push({ name: null, label: 'thumbnail', offset: rest + 1, size: restSize - 1, data: data.subarray(rest + 1, rest + restSize) });
        const codeField = field(
            'Kind',
            rest,
            1,
            kinds[code] ?? `${byteHex(code)}: none JFIF defines`,
            'What kind of thumbnail follows: a JPEG of its own, or pixels with a palette or without.',
            'extension_code',
            byteHex(code)
        );
        const note = 'JFIF’s extension: a thumbnail of the picture.';
        if (code !== 0x11 && code !== 0x13)
            return { name: 'JFIF extension', value: kinds[code], note, children: [idField, codeField, field('Thumbnail', rest + 1, restSize - 1, bytesLabel(restSize - 1))] };
        // Uncompressed thumbnails: a width and a height, then (1 byte per pixel) a 256-color RGB palette and the indexes, or RGB pixels.
        const [w, h] = [data[rest + 1], data[rest + 2]];
        const palette = code === 0x11 ? 768 : 0;
        const pixels = w * h * (code === 0x11 ? 1 : 3);
        return {
            name: 'JFIF extension',
            value: `${kinds[code]}, ${w} × ${h}`,
            note,
            children: [
                idField,
                codeField,
                field('Width', rest + 1, 1, `${w} pixels`, 'How wide the thumbnail is.', 'Xthumbnail', w),
                field('Height', rest + 2, 1, `${h} pixels`, 'How high it is.', 'Ythumbnail', h),
                ...(palette ? [field('Palette', rest + 3, palette, '256 colors', 'The colors the pixels are numbers into: red, green and blue, a byte each.', 'palette')] : []),
                field('Pixels', rest + 3 + palette, pixels, bytesLabel(pixels), code === 0x11 ? 'A byte each: a color’s number in the palette.' : 'Red, green and blue, a byte each.'),
            ],
        };
    }
    if (index === 0 && (id.startsWith('II') || id.startsWith('MM')) && ascii(data, p + 6, 4) === 'HEAP') {
        // Canon's Camera Image File Format: a byte order, the header length, a type ("HEAPJPGM" in a JPEG) and a version, then a heap of records.
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const little = data[p] === 0x49;
        return {
            name: 'Canon CIFF',
            note: 'Canon’s camera data, in its Camera Image File Format, from cameras before EXIF.',
            children: [
                field('Byte order', p, 2, ascii(data, p, 2), 'II for little-endian numbers, MM for big-endian.'),
                field('Header length', p + 2, 4, bytesLabel(view.getUint32(p + 2, little))),
                field('Type', p + 6, 8, ascii(data, p + 6, 8)),
                field('Version', p + 14, 4, `${view.getUint16(p + 14, little)}.${view.getUint16(p + 16, little)}`),
                field('Heap', p + 18, size - 18, bytesLabel(size - 18), "Canon's records: the camera's settings and the like."),
            ],
        };
    }
    if (index === 0 && id === 'AVI1') {
        return {
            name: 'AVI1',
            note: 'Motion JPEG’s mark: the picture is a frame of a video.',
            children: [
                idField,
                field('Field', rest, 1, ['Not interlaced', 'Odd', 'Even'][data[rest]] ?? String(data[rest]), 'Which video field this frame was taken from.'),
                field('Reserved', rest + 1, restSize - 1),
            ],
        };
    }
    if (index === 0 && id.startsWith('Ocad')) {
        const text = ascii(data, p, size);
        return {
            name: 'Photobucket',
            value: text.match(/\$Rev: *(\d+)/)?.[1],
            note: 'Photobucket’s mark, from its upload tools.',
            children: [field('Text', p, size, text.replace(/\0/g, ' ').trim())],
        };
    }
    if (index === 1 && id === 'Exif') {
        // "Exif" and two NULs, then the TIFF structure.
        const base = p + 6;
        const exifId = field('Identifier', p, 6, 'Exif', '“Exif” and two NULs.', 'Exif Identifier Code');
        if (data[base] !== 0x49 && data[base] !== 0x4d) {
            warnings.push('The EXIF segment has no TIFF byte order.');
            return { name: 'EXIF', children: [exifId, field('Data', base, p + size - base, bytesLabel(p + size - base))] };
        }
        const exif = readExif(data, base, p + size);
        if (exif.thumbnail)
            entries.push({
                name: null,
                label: 'exif thumbnail',
                offset: exif.thumbnail.offset,
                size: exif.thumbnail.length,
                data: data.subarray(exif.thumbnail.offset, exif.thumbnail.offset + exif.thumbnail.length),
            });
        return {
            name: 'EXIF',
            note: 'The camera’s data: its make and settings, when and where the picture was taken, and a thumbnail. It’s laid out as a TIFF file is.',
            children: [exifId, ...exif.fields],
            exif,
        };
    }
    if (index === 1 && (id === 'http://ns.adobe.com/xap/1.0/' || id === 'http://ns.adobe.com/xmp/extension/')) {
        const extended = id.endsWith('extension/');
        // Extended XMP chunks start with the full packet's MD5 (32 hex characters), its length and this chunk's offset.
        const at = extended ? rest + 40 : rest;
        const text = new TextDecoder().decode(data.subarray(at, p + size));
        texts.push({ title: extended ? 'XMP (extended)' : 'XMP', text });
        const full = ((data[rest + 32] << 24) | (data[rest + 33] << 16) | u16(rest + 34)) >>> 0;
        const offset = ((data[rest + 36] << 24) | (data[rest + 37] << 16) | u16(rest + 38)) >>> 0;
        return {
            name: extended ? 'XMP extension' : 'XMP',
            note: extended
                ? 'Part of XMP metadata too long for one segment: the parts join, by their offsets, into one packet.'
                : 'Adobe’s XMP metadata, as XML: titles, keywords, ratings, editing history and the like.',
            children: [
                idField,
                ...(extended
                    ? [
                          field('Packet ID', rest, 32, ascii(data, rest, 32), 'The MD5 of the whole extended packet, as 32 hexadecimal digits: the parts with the same one go together.', 'GUID'),
                          field('Full length', rest + 32, 4, bytesLabel(full), 'How long the whole extended packet is.', 'full length', full),
                          field('Offset', rest + 36, 4, n(offset), 'Where in the whole packet this part goes.', 'offset', offset),
                      ]
                    : []),
                field('Packet', at, p + size - at, bytesLabel(p + size - at), 'The XML (RDF) metadata.', 'XMP packet'),
            ],
        };
    }
    if (index === 2 && id === 'ICC_PROFILE') {
        return {
            name: 'ICC profile',
            value: `Part ${data[rest]} of ${data[rest + 1]}`,
            note: 'An ICC color profile, which says exactly what the colors mean. Profiles too long for one segment are split across several.',
            children: [
                idField,
                field('Part', rest, 1, data[rest], 'Which part of the profile this is, counting from 1.', 'sequence number'),
                field('Parts', rest + 1, 1, data[rest + 1], 'How many parts the profile is split into.', 'number of chunks'),
                field('Profile', rest + 2, restSize - 2, bytesLabel(restSize - 2), 'This part of the profile’s bytes.'),
            ],
        };
    }
    if (index === 2 && id === 'MPF')
        return raw('Multi-Picture Format', 'CIPA’s Multi-Picture Format: where the other pictures after this one are (a preview, the other half of a 3D pair), laid out as a TIFF file is.');
    if (index === 2 && id === 'FPXR') return raw('FlashPix', 'Kodak’s FlashPix data, which some cameras keep.');
    if (index === 13 && id === 'Photoshop 3.0') return raw('Photoshop', 'Photoshop’s image resource blocks ("8BIM"), with any IPTC captions and keywords.');
    if (index === 14 && id === 'Adobe') {
        const transform = data[p + 11];
        const transforms = ['None: RGB or CMYK as they are', 'YCbCr', 'YCCK'];
        return {
            name: 'Adobe',
            value: ['RGB or CMYK', 'YCbCr', 'YCCK'][transform],
            note: 'Adobe’s segment, which says what the components are: the only way to tell RGB from YCbCr, or CMYK from YCCK, when there’s no JFIF.',
            children: [
                field('Identifier', p, 5, 'Adobe', '“Adobe”, with no NUL after it.', 'Identifier'),
                field('Version', p + 5, 2, u16(p + 5), 'The version of Adobe’s DCT encoder: 100 or 101.', 'DCTEncodeVersion'),
                field('Flags 0', p + 7, 2, `0x${hex(u16(p + 7), 4)}`, 'Bit 15 says the encoder blended the picture before coding it. Readers ignore it.', 'APP14Flags0'),
                field('Flags 1', p + 9, 2, `0x${hex(u16(p + 9), 4)}`, 'Unused: 0.', 'APP14Flags1'),
                field('Color transform', p + 11, 1, `${transform} (${transforms[transform] ?? 'none Adobe defines'})`, 'What the components are: 0, RGB or CMYK; 1, YCbCr; 2, YCCK.', 'ColorTransform'),
            ],
            adobe: transform,
        };
    }
    if (index === 12 && id === 'Ducky') return raw('Photoshop "Save for Web"', 'Photoshop’s “Save for Web” settings: the quality, and any comment and copyright.');
    return id && /^[\x20-\x7e]+$/.test(id) ? raw(id) : { name: 'Unknown', children: [field('Data', p, size, bytesLabel(size))] };
}

function colorOf(components: { id: number; h: number; v: number }[], adobe: number | null): string {
    if (components.length === 1) return 'Grayscale';
    if (components.length === 4) return adobe === 2 ? 'YCCK' : 'CMYK';
    if (components.length !== 3) return `${components.length} components`;
    if (adobe === 0 || components.map((c) => String.fromCharCode(c.id)).join('') === 'RGB') return 'RGB';
    const [y, cb, cr] = components;
    const subsampling =
        cb.h === cr.h && cb.v === cr.v ? ({ '1,1': '4:4:4', '2,1': '4:2:2', '2,2': '4:2:0', '1,2': '4:4:0', '4,1': '4:1:1' } as Record<string, string>)[`${y.h / cb.h},${y.v / cb.v}`] : undefined;
    return `YCbCr${subsampling ? ` ${subsampling}` : ''}`;
}

export default parser;

/** Whether a JPEG starts anywhere in these bytes (FF D8 FF). */
function hasStart(bytes: Uint8Array): boolean {
    for (let i = bytes.indexOf(0xff); i >= 0 && i + 2 < bytes.length; i = bytes.indexOf(0xff, i + 1)) if (bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) return true;
    return false;
}
