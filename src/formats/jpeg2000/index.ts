import { bytesLabel, field } from '../../core/bytes';
import { Budget, n, plural } from '../../core/field-reader';
import { TooBig } from '../../core/limits';
import { append } from '../../core/math';
import type { Entry, Field, FormatParser, Preview } from '../../core/types';
import { exifSummary, whereTaken } from '../tiff/ifd';
import { HIGH_THROUGHPUT, MIXED } from './blocks';
import { BRANDS, readBoxes, resolutionText, type Box, type FileInfo } from './boxes';
import { CAP, COC, COD, COM, indexSize, readCodestream, TLM, u16, u32, type Codestream, type Segment, type TilePart } from './codestream';
import { drawPicture, NO_COLOR } from './color';
import { decodeCodestream, readCoding } from './decode';
import { codestreamFields, ORDERS, sampleBits } from './fields';
import type { Packet } from './packets';

/**
 * JPEG 2000 pictures (ITU T.800, which is ISO/IEC 15444-1): the codestream alone (.j2k, .j2c), or in a JP2 file, a
 * string of boxes that say what its colors are. Used for cinema, medical scans, maps and satellite pictures, scanned
 * books, and pictures in PDFs. Unlike a JPEG, it's split by wavelets instead of in blocks of 8 by 8, can lose nothing
 * at all, and one file holds the picture at several sizes and qualities: a reader stops where it has enough.
 *
 * JPX (Part 2, T.801) and other files of the family are read as far as they're like JP2. High-throughput pictures
 * (HTJ2K, Part 15, T.814: .jph, or .jhc for a codestream alone) differ in how their blocks are coded (fast-blocks.ts).
 */

/** The most codestreams drawn from one file: a JPX animation can have hundreds. */
const MOST_STREAMS = 12;
/** Packets kept to show, across the file. */
const MOST_PACKETS = 20_000;

interface Stream {
    cs: Codestream | null;
    box: Box | null;
}

const parser: FormatParser = {
    parse(data) {
        const warnings: string[] = [];
        const budget = new Budget();
        const streams: Stream[] = [];
        const pictures: { title: string; preview: Preview }[] = [];
        let drawn = 0;

        /** Reads a codestream, and draws it with its packets noted for its fields. */
        const read = (start: number, limit: number, box: Box | null): { fields: Field[]; draw: (info: FileInfo | null) => void } => {
            const cs = readCodestream(data, start, limit);
            streams.push({ cs, box });
            const packets = new Map<TilePart, Packet[]>();
            const number = streams.length;
            const where = () => (streams.length > 1 ? `Codestream ${number}: ` : '');
            let decoded: ReturnType<typeof decodeCodestream> | null = null;
            let why: string | null = null;
            // The tile's packets count from its first part's data, on through the others'.
            const places = new Map<number, { part: TilePart; from: number }[]>();
            for (const part of cs.tileParts) {
                const list = places.get(part.tile) ?? [];
                const last = list.at(-1);
                list.push({ part, from: last ? last.from + last.part.end - last.part.data : 0 });
                places.set(part.tile, list);
            }
            let kept = 0;
            if (drawn++ < MOST_STREAMS) {
                try {
                    decoded = decodeCodestream(data, cs, {
                        seen: (tile, p) => {
                            if (kept >= MOST_PACKETS) return;
                            const at = places.get(tile)?.findLast((x) => x.from <= p.at);
                            // One that runs on into the next part has no one place in the file.
                            if (!at || p.end - at.from > at.part.end - at.part.data) return;
                            kept++;
                            const by = at.part.data - at.from;
                            const list = packets.get(at.part) ?? [];
                            list.push({ ...p, at: p.at + by, body: p.body + by, end: p.end + by });
                            packets.set(at.part, list);
                        },
                    });
                } catch (e) {
                    why = e instanceof TooBig ? e.message : (e as Error).message;
                }
            }
            const fields = codestreamFields(data, cs, packets, budget);
            if (cs.end < limit && box) {
                fields.push(field('After the codestream', cs.end, limit - cs.end, bytesLabel(limit - cs.end), 'Not part of the codestream, though its box says it is.'));
                if (cs.endMarker !== null) warnings.push(`${where()}${bytesLabel(limit - cs.end)} after the codestream’s end are in its box but aren’t part of it.`);
            }
            return {
                fields,
                draw: (info) => {
                    for (const p of cs.problems) warnings.push(where() + p);
                    for (const wrong of [checkLengths(data, cs), checkFast(data, cs)]) if (wrong) warnings.push(where() + wrong);
                    if (why) warnings.push(`${where()}The picture couldn’t be drawn: ${why}`);
                    if (!decoded) return;
                    for (const p of decoded.problems) warnings.push(where() + p);
                    try {
                        const { width, height, rgba, note } = drawPicture(cs.size, decoded, info?.color ?? NO_COLOR);
                        if (note) warnings.push(where() + note);
                        const smaller = decoded.halved ? ` (at 1/${2 ** decoded.halved} of its size: it’s too large to draw whole)` : '';
                        pictures.push({ title: `${streams.length > 1 ? `Codestream ${number}` : 'Picture'}${smaller}`, preview: { kind: 'picture', width, height, rgba } });
                    } catch (e) {
                        warnings.push(`${where()}The picture couldn’t be drawn: ${(e as Error).message}`);
                    }
                },
            };
        };

        let info: FileInfo | null = null;
        let fields: Field[];
        let end: number;
        const draws: ((info: FileInfo | null) => void)[] = [];
        if (data[0] === 0xff) {
            const one = read(0, data.length, null);
            ({ fields } = one);
            draws.push(one.draw);
            end = streams[0].cs!.end;
        } else {
            info = readBoxes(data, budget, (box) => {
                try {
                    const one = read(box.body, box.end, box);
                    draws.push(one.draw);
                    return one.fields;
                } catch (e) {
                    warnings.push(`The codestream at byte ${n(box.body)} can’t be read: ${(e as Error).message}`);
                    streams.push({ cs: null, box });
                    return [];
                }
            });
            ({ fields, end } = info);
            if (info.order[0] !== 'jP  ') throw new Error('No JPEG 2000 signature box.');
            append(warnings, info.warnings);
            if (streams[0]?.cs) append(warnings, checkHeader(info, streams[0].cs));
            if (info.brand !== 'mjp2' && !streams.length) warnings.push('There’s no codestream box (jp2c), so no picture.');
        }
        for (const draw of draws) draw(info);
        const first = streams.find((s) => s.cs)?.cs ?? null;

        const summary: [string, string][] = [];
        const entries: Entry[] = [];
        if (info?.brand) summary.push(['File', BRANDS[info.brand] ?? info.brand]);
        if (first) summary.push(...describe(data, first));
        // One made of tables is drawn as plain gray, RGB or CMYK.
        const profile = typeof info?.color.space === 'string' && !info.color.profile && !info.color.video ? ' (not applied, so its colors are close, not exact)' : '';
        if (info?.colorName)
            summary.push(['Color', info.color.palette ? `${info.colorName}, through a palette of ${plural(info.color.palette.columns[0].values.length, 'color')}` : info.colorName + profile]);
        if (info?.resolution && info.resolution.across > 0) summary.push(['Resolution', resolutionText(info.resolution.across, info.resolution.down)]);
        if (streams.length > 1) summary.push(['Codestreams', n(streams.length)]);
        if (streams.length > MOST_STREAMS) pictures.push({ title: 'More', preview: { kind: 'text', text: `Only the first ${MOST_STREAMS} of its ${n(streams.length)} codestreams are drawn.` } });
        // In a JP2 file, the codestream on its own is a picture other programs read too.
        for (const { cs, box } of streams.slice(0, 200)) {
            if (!box || !cs) continue;
            const stored = data.subarray(box.body, cs.end);
            entries.push({ name: null, label: streams.length > 1 ? `codestream ${entries.length + 1}.j2c` : 'codestream.j2c', offset: box.body, size: stored.length, data: stored });
        }
        if (info) {
            append(entries, info.entries);
            for (const t of info.texts) pictures.push({ title: t.title, preview: { kind: 'text', text: t.text } });
            if (info.exif) {
                summary.push(...exifSummary(info.exif));
                append(warnings, info.exif.warnings);
                const where = whereTaken(info.exif);
                if (where) pictures.push(where);
            }
        }
        return {
            title: info ? `Picture (${info.brand === 'jp2 ' || !info.brand ? 'JPEG 2000' : (BRANDS[info.brand] ?? 'JPEG 2000')})` : 'Picture (JPEG 2000 codestream)',
            summary,
            fields,
            entries: entries.length ? entries : undefined,
            preview: pictures.length === 1 ? pictures[0].preview : pictures.length ? { kind: 'stack', items: pictures } : undefined,
            end,
            warnings,
        };
    },
};

/** Whether the list of tile parts' lengths (TLM, section A.7.1) has those they say themselves, when it's in their order. */
function checkLengths(d: Uint8Array, cs: Codestream): string | null {
    const lengths: number[] = [];
    for (const s of cs.main.filter((m) => m.code === TLM)) {
        const style = d[s.body + 1];
        const tile = (style >> 4) & 3;
        const size = style & 0x40 ? 4 : 2;
        for (let at = s.body + 2; at + tile + size <= s.end; at += tile + size) lengths.push(size === 4 ? u32(d, at + tile) : u16(d, at + tile));
    }
    if (!lengths.length || lengths.length < cs.tileParts.length) return null;
    const at = cs.tileParts.findIndex((p, i) => p.length && p.length !== lengths[i]);
    if (at < 0) return null;
    return `The list of tile parts’ lengths (TLM) says part ${n(at + 1)} takes ${bytesLabel(lengths[at])}, but it says itself it takes ${bytesLabel(cs.tileParts[at].length)}: a reader that goes by the list ends up in the wrong place.`;
}

/** Whether the header says it's high-throughput where it is (T.814 sections A.3.1 and A.3.2): a reader goes by that to know whether it can draw it. */
function checkFast(d: Uint8Array, cs: Codestream): string | null {
    // The style of blocks comes after how the packets are packed in COD, and after the component in COC.
    const styleAt = (s: Segment) => s.body + (s.code === COD ? 8 : indexSize(cs.size) + 4);
    const flags = [...cs.main, ...cs.tileParts.flatMap((p) => p.segments)].filter((s) => (s.code === COD || s.code === COC) && styleAt(s) < s.end).map((s) => d[styleAt(s)]);
    if (!flags.some((f) => f & HIGH_THROUGHPUT)) return null;
    const cap = cs.main.find((s) => s.code === CAP);
    if (!cap || !(u32(d, cap.body) & (1 << 17)))
        return 'Its blocks are coded with high throughput (HTJ2K), but no extended capabilities segment (CAP) says so: a reader that goes by that can’t know it can’t draw it.';
    // Part 15's own follows those of the parts before it.
    let at = cap.body + 4;
    for (let bits = u32(d, cap.body) >>> 18; bits; bits >>>= 1) at += (bits & 1) * 2;
    if (at + 2 <= cap.end && u16(d, at) < 0x4000 && flags.some((f) => !(f & HIGH_THROUGHPUT)))
        return 'Its extended capabilities (CAP) say all its blocks are coded with high throughput, but its coding style says some aren’t.';
    return null;
}

/** A picture's headline facts, from its main header. */
function describe(d: Uint8Array, cs: Codestream): [string, string][] {
    const { size } = cs;
    const out: [string, string][] = [['Size', `${n(size.x1 - size.x0)} × ${n(size.y1 - size.y0)}`]];
    const kinds = [...new Set(size.components.map((c) => sampleBits((c.bits - 1) | (c.signed ? 128 : 0))))];
    out.push(['Components', `${n(size.components.length)}, ${kinds.length > 1 ? 'of different sizes' : `${kinds[0]} each`}`]);
    try {
        const { packing, style, styles, quantization } = readCoding(d, cs.main, size);
        if (style && packing) {
            const exact = style.reversible && quantization?.kind === 0 && [...styles.values()].every((s) => s.reversible);
            out.push(['Compression', exact ? 'Wavelets that lose nothing (5/3), unless the file was cut down' : 'Lossy']);
            out.push([
                'Inside',
                `${plural(style.levels + 1, 'resolution')}, ${plural(packing.layers, 'quality layer')}${size.across * size.down > 1 ? `, ${plural(size.across * size.down, 'tile')}` : ''}`,
            ]);
            if (style.flags & HIGH_THROUGHPUT) out.push(['Blocks', style.flags & MIXED ? 'High throughput (HTJ2K) and the original way, mixed' : 'High throughput (HTJ2K)']);
            if (ORDERS[packing.order]) out.push(['Order', ORDERS[packing.order].split(' (')[0]]);
        }
    } catch {
        // What's wrong with the header is said where the picture is drawn.
    }
    const made = cs.main.find((s) => s.code === COM && u16(d, s.body) === 1);
    if (made) {
        const text = new TextDecoder('iso-8859-15')
            .decode(d.subarray(made.body + 2, made.end))
            .replace(/[\0\s]+/g, ' ')
            .trim();
        if (text) out.push(['Comment', text.length > 120 ? `${text.slice(0, 120)}…` : text]);
    }
    return out;
}

/** Whether what the JP2 file's header says is so in the codestream. */
function checkHeader(info: FileInfo, cs: Codestream): string[] {
    const out: string[] = [];
    const jp2 = info.brand === 'jp2 ' || info.fits.includes('jp2 ');
    if (info.order[1] !== 'ftyp') out.push('The second box should say the file’s type (ftyp).');
    if (!info.size) {
        if (jp2) out.push(info.order.includes('jp2h') ? 'The header has no picture size box (ihdr).' : 'There’s no header box (jp2h), which says what the colors are.');
        return out;
    }
    const { size } = cs;
    const [width, height] = [size.x1 - size.x0, size.y1 - size.y0];
    if (info.size.width !== width || info.size.height !== height)
        out.push(`The file’s header says the picture is ${n(info.size.width)} × ${n(info.size.height)}, but the codestream is ${n(width)} × ${n(height)}.`);
    if (info.size.components !== size.components.length)
        out.push(`The file’s header says there are ${plural(info.size.components, 'component')}, but the codestream has ${n(size.components.length)}.`);
    if (info.size.compression !== 7) out.push(`The file’s header says its compression is ${info.size.compression}; JPEG 2000 is 7.`);
    const stored = size.components.map((c) => (c.bits - 1) | (c.signed ? 128 : 0));
    const said = info.size.bits === 255 ? info.bits : stored.map(() => info.size!.bits);
    if (!said) out.push('The file’s header says the components differ in bits, but has no box (bpcc) that says how.');
    else {
        const wrong = stored.findIndex((b, i) => said[i] !== undefined && said[i] !== b);
        if (wrong >= 0) out.push(`The file’s header says component ${wrong} has ${sampleBits(said[wrong])}, but the codestream has ${sampleBits(stored[wrong])}.`);
    }
    if (info.color.palette && !info.color.mapping) out.push('There’s a palette, but no box (cmap) that says how to use it: it’s used as if for the first component.');
    if (info.colorName === null && jp2) out.push('Nothing says what the picture’s colors are (colr): they’re guessed from its components.');
    if (info.order.indexOf('jp2h') > info.order.indexOf('jp2c') && info.order.includes('jp2c')) out.push('The header box (jp2h) comes after the picture, and should come before.');
    return out;
}

export default parser;
