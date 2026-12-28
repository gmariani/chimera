import { bytesLabel, field } from '../../core/bytes';
import { lzwSteps } from '../../core/lzw-steps';
import { stepBudget, stepFields, type Steps } from '../../core/steps';
import type { Entry, Field, FormatParser, Preview } from '../../core/types';
import { zlibFields } from '../../core/zlib-fields';
import { packBitsSteps } from '../bitmap-steps';
import { chunksOf, decodeTiff } from './decode';
import { COMPRESSIONS, exifSummary, PHOTOMETRICS, readTiff, whereTaken, type Ifd, type Tiff } from './ifd';
import { minOf, maxOf } from '../../core/math';

/**
 * TIFF pictures (TIFF 6.0): a header, then a chain of IFDs, each a page with
 * its tags, which say where the page's strips or tiles of picture data are and
 * how to read them. Camera raw files (DNG, NEF, CR2) are TIFFs too: their
 * first IFD is usually a preview, with the sensor data in a SubIFD.
 */

/** At most this many strips or tiles are listed per picture. */
const MAX_CHUNKS = 2048;
/** At most this many pages are drawn. */
const MAX_PAGES = 64;

const describe = (tiff: Tiff, ifd: Ifd) => {
    const one = (tag: number) => tiff.values(ifd.entries.get(tag))[0];
    const bits = tiff.values(ifd.entries.get(0x102));
    const photometric = one(0x106);
    return {
        width: one(0x100),
        height: one(0x101),
        compression: COMPRESSIONS[one(0x103) ?? 1] ?? `Compression ${one(0x103)}`,
        color: `${photometric !== undefined ? (PHOTOMETRICS[photometric] ?? `Photometric ${photometric}`) : 'Unknown'}, ${bits.length > 1 ? `${bits.join('/')} bits` : `${bits[0] ?? 1}-bit`}`,
        // NewSubfileType bit 0: a reduced-resolution copy (a thumbnail or preview).
        reduced: ((one(0xfe) ?? 0) & 1) === 1,
    };
};

const parser: FormatParser = {
    parse(data) {
        const magic = data[0] === 0x49 ? data[2] | (data[3] << 8) : (data[2] << 8) | data[3];
        if (magic === 43) throw new Error("BigTIFF (64-bit offsets) isn't read yet.");
        if ((data[0] !== 0x49 && data[0] !== 0x4d) || data[0] !== data[1] || magic !== 42) throw new Error('No TIFF header (II or MM, then 42).');
        const tiff = readTiff(data, 0, data.length, 'file');
        const warnings = [...tiff.warnings];
        const fields: Field[] = [...tiff.fields];
        const entries: Entry[] = [];
        const steps = stepBudget();
        const items: { title: string; preview: Preview }[] = [];

        tiff.images.forEach((ifd, i) => {
            // Where its picture data is.
            const { tiled, offsets, counts } = chunksOf(tiff, ifd);
            if (offsets.length) {
                const kind = tiled ? 'Tile' : 'Strip';
                const one = (tag: number) => tiff.values(ifd.entries.get(tag))[0];
                const [width, height] = [one(0x100) ?? 0, one(0x101) ?? 0];
                // Which part of the picture each strip or tile holds, when the tags say.
                const rows = Math.min(one(0x116) ?? height, height) || height;
                const across = tiled && one(0x142) ? Math.ceil(width / one(0x142)) : 0;
                const where = (k: number): string => {
                    if (tiled) return across ? `, row ${Math.floor(k / across) + 1} of tiles, column ${(k % across) + 1}` : '';
                    if (!rows) return '';
                    // With each sample in a plane of its own, every plane has its strips in turn.
                    const perPlane = Math.ceil(height / rows);
                    const plane = one(0x11c) === 2 ? Math.floor(k / perPlane) : 0;
                    const first = (k % perPlane) * rows;
                    const last = Math.min(first + rows, height);
                    const range = last - first === 1 ? `row ${first + 1}` : `rows ${(first + 1).toLocaleString('en-US')} to ${last.toLocaleString('en-US')}`;
                    return last > first ? `, ${range}${one(0x11c) === 2 ? ` of plane ${plane + 1}` : ''}` : '';
                };
                // How much each unpacks to: rows of whole bytes. Color at a lower resolution than brightness takes less, so there it's left open.
                const compression = one(0x103);
                const chunkWidth = (tiled ? one(0x142) : width) ?? width;
                const rowBytes = Math.ceil((chunkWidth * (one(0x11c) === 2 ? 1 : (one(0x115) ?? 1)) * (one(0x102) ?? 1)) / 8);
                const unpacked = (k: number) =>
                    one(0x106) === 6 ? Infinity : rowBytes * (tiled ? (one(0x143) ?? height) : Math.min(rows, height - (k % Math.max(1, Math.ceil(height / rows))) * rows));
                const zlib = compression === 8 || compression === 32946;
                const inSteps = (zlib || compression === 5 || compression === 32773) && one(0x10a) !== 2;
                const lzwStep = (s: Steps) => {
                    // Before TIFF 6, the codes were stored the other way round, as GIF's are; such data starts 00 01.
                    const old = s.u8At(s.at) === 0 && (s.u8At(s.at + 1) & 1) === 1;
                    lzwSteps(s, { bits: 8, highFirst: !old, early: !old, clear: 'ClearCode', end: 'EoiCode', value: 'Byte' });
                };
                const children = offsets.slice(0, MAX_CHUNKS).map((at, k): Field => {
                    const whole = field(
                        `${kind} ${k + 1}`,
                        at,
                        counts[k] ?? 0,
                        `${bytesLabel(counts[k] ?? 0)}${where(k)}`,
                        k ? undefined : tiled ? 'A square of the picture, compressed on its own.' : 'A run of whole rows, compressed on its own.'
                    );
                    if (!inSteps || !steps.open || !counts[k] || at + counts[k] > data.length) return whole;
                    if (zlib) return { ...whole, children: zlibFields(data, at, counts[k], steps) };
                    return { ...whole, children: stepFields(data, at, at + counts[k], unpacked(k), steps, compression === 5 ? lzwStep : packBitsSteps) };
                });
                const total = counts.reduce((a, b) => a + b, 0);
                const start = minOf(offsets);
                const end = maxOf(offsets.map((at, k) => at + (counts[k] ?? 0)));
                fields.push({
                    name: `${ifd.name} data`,
                    offset: start,
                    length: end - start,
                    value: `${offsets.length} ${kind.toLowerCase()}${offsets.length === 1 ? '' : 's'}, ${bytesLabel(total)}`,
                    note: tiled ? 'The picture data, tile by tile, where TileOffsets and TileByteCounts say.' : 'The picture data, strip by strip, where StripOffsets and StripByteCounts say.',
                    children,
                });
                if (offsets.length > MAX_CHUNKS) warnings.push(`${ifd.name} has ${offsets.length} ${kind.toLowerCase()}s; the first ${MAX_CHUNKS} are listed.`);
            }
            // A JPEG of its own (old-style JPEG, or a camera's preview).
            const [jpegAt] = tiff.values(ifd.entries.get(0x201));
            const [jpegLength] = tiff.values(ifd.entries.get(0x202));
            if (jpegAt !== undefined && jpegLength > 0 && jpegAt + jpegLength <= data.length) {
                fields.push(
                    field(
                        `${ifd.name} JPEG`,
                        jpegAt,
                        jpegLength,
                        bytesLabel(jpegLength),
                        'A JPEG of its own, where JPEGInterchangeFormat and JPEGInterchangeFormatLength say: old-style JPEG data, or a camera’s preview.'
                    )
                );
                entries.push({ name: null, label: `${ifd.name.replace(/ › /g, ' ')} jpeg`, offset: jpegAt, size: jpegLength, data: data.subarray(jpegAt, jpegAt + jpegLength) });
            }
            if (i >= MAX_PAGES) return;
            const d = describe(tiff, ifd);
            const title = `${ifd.name}: ${d.width} × ${d.height}${d.reduced ? ' (reduced)' : ''}`;
            try {
                items.push({ title, preview: { kind: 'picture', ...decodeTiff(data, tiff, ifd) } });
            } catch (e) {
                warnings.push(`${ifd.name} couldn't be drawn: ${(e as Error).message}`);
            }
        });

        const xmp = tiff.images[0]?.entries.get(0x2bc);
        if (xmp && xmp.at + xmp.count <= data.length) items.push({ title: 'XMP', preview: { kind: 'text', text: new TextDecoder().decode(data.subarray(xmp.at, xmp.at + xmp.count)) } });

        const where = whereTaken(tiff);
        if (where) items.push(where);

        const first = tiff.images[0] && describe(tiff, tiff.images[0]);
        const chain = tiff.images.filter((i) => !i.name.includes('SubIFD')).length;
        const summary: [string, string][] = [];
        if (first) summary.push(['Size', `${first.width} × ${first.height}`], ['Color', first.color], ['Compression', first.compression]);
        if (chain > 1) summary.push(['Pages', String(chain)]);
        if (tiff.images.length > chain) summary.push(['SubIFDs', String(tiff.images.length - chain)]);
        summary.push(['Byte order', tiff.little ? 'Little-endian (II)' : 'Big-endian (MM)']);
        summary.push(...exifSummary(tiff));

        return {
            title: `Picture (TIFF${tiff.tags.has('DNGVersion') ? ', DNG' : ''})`,
            summary,
            fields,
            entries: entries.length ? entries : undefined,
            preview: items.length === 1 ? items[0].preview : items.length ? { kind: 'stack', items } : undefined,
            warnings,
        };
    },
};

export default parser;
