import { Bytes, bytesLabel, field } from '../../core/bytes';
import { type Budget, h, n, notBrokenDown, plural, textOf } from '../../core/field-reader';
import type { DrawingPreview, Field, Preview } from '../../core/types';
import { decodeDib, dibColors } from '../dib';
import { type MetafileDrawer, placeable } from '../metafile/inside';
import { unpackHelp, unpackRuns } from './lz77';
import { HelpReader, type References } from './values';

/**
 * Pictures as Windows Help keeps them, in its |bm files and inside topics, and as the SHG (hotspot editor) and MRB
 * (multi-resolution bitmap) files it was given them in: "lP" or "lp", how many pictures (several resolutions of one),
 * where each is. Each is a bitmap (5, device-dependent; 6, a DIB) or a metafile (8), packed as it is (0), in runs (1),
 * in LZ77 (2) or both (3); a header of compressed numbers (resolution, planes, bits a pixel, size, colors, where its
 * data and hotspots are), a DIB's colors, then the data, and the hotspots: each a kind (a jump, a popup, a macro), a
 * rectangle, and a name and a target. As helpdeco's helpfile.txt describes them; a DDB's rows padded to 2 bytes and
 * drawn in black and white, as helpdeco draws them (it's the ground truth the tests compare with).
 */

export interface Hotspot {
    kind: string;
    /** Its code: 0xC8 and 0xCC a macro, 0xE2 to 0xE7 a popup or jump by context name, 0xEA to 0xEF into another file or window. */
    code: number;
    /** The context name's hash, for 0xE2 to 0xE7. */
    hash: number;
    x: number;
    y: number;
    width: number;
    height: number;
    name: string;
    target: string;
}

export interface HelpPicture {
    kind: 'bitmap' | 'metafile';
    width: number;
    height: number;
    about: string;
    /** Drawn, for a bitmap that could be. */
    rgba?: Uint8Array;
    /** Drawn, for a metafile that could be; `width` and `height` are in its own units, not pixels. */
    drawing?: DrawingPreview;
    /** How many of a metafile's units make an inch. */
    inch?: number;
    /** The picture as a file of its own: a .bmp, or a .wmf with a placeable header. */
    file?: Uint8Array;
    hotspots: Hotspot[];
}

const KINDS: Record<number, string> = { 5: 'device-dependent bitmap', 6: 'bitmap (DIB)', 8: 'metafile' };
const PACKING = ['as it is', 'in runs', 'LZ77', 'LZ77 and runs'];
const MAPPING = ['', 'MM_TEXT', 'MM_LOMETRIC', 'MM_HIMETRIC', 'MM_LOENGLISH', 'MM_HIENGLISH', 'MM_TWIPS', 'MM_ISOTROPIC', 'MM_ANISOTROPIC'];
const MAPPING_NOTES = ['', 'pixels', '0.1 mm', '0.01 mm', '0.01 inch', '0.001 inch', 'twips', 'any unit, the same across and down', 'any unit, stretched to fit'];
/** For the modes whose units have a size; the last two are given hundredths of a millimeter. */
const UNITS_PER_INCH = [2540, 96, 254, 2540, 100, 1000, 1440, 2540, 2540];
const HOTSPOTS: Record<number, string> = {
    0xc8: 'macro',
    0xcc: 'macro, invisible',
    0xe2: 'popup',
    0xe3: 'jump',
    0xe6: 'popup, invisible',
    0xe7: 'jump, invisible',
    0xea: 'popup into another file',
    0xeb: 'jump into another file or window',
    0xee: 'popup into another file, invisible',
    0xef: 'jump into another file or window, invisible',
};

/** The most a picture is unpacked to: no help picture comes near it. */
const MOST = 1 << 26;

/** How many screen pixels one of a picture's units takes: a bitmap's are pixels. */
export const pixelsPerUnit = (p: HelpPicture): number => (p.inch ? 96 / p.inch : 1);
/** A picture on its own, as a preview; null for one that can't be drawn. */
export const pictureShown = (p: HelpPicture): Preview | null => p.drawing ?? (p.rgba ? { kind: 'picture', width: p.width, height: p.height, rgba: p.rgba } : null);

/** What a file of help pictures holds. */
export interface PictureFile {
    pictures: HelpPicture[];
    fields: Field[];
    problems: string[];
}

/** Reads the SHG/MRB container at `at` (its "lP"), at most to `end`; offsets in it count from `at`. */
export function readPictures(data: Uint8Array, at: number, end: number, what: string, budget: Budget, refs: References, drawer: MetafileDrawer): PictureFile {
    const b = new Bytes(data);
    const problems: string[] = [];
    const pictures: HelpPicture[] = [];
    const magic = b.u16(at);
    const count = b.u16(at + 2);
    if (at + 4 > end || (magic !== 0x506c && magic !== 0x706c)) return { pictures, fields: [], problems: [`${what} isn’t a picture: it doesn’t start with "lP" or "lp".`] };
    if (at + 4 + count * 4 > end) return { pictures, fields: [], problems: [`${what} says it has ${count} pictures, more than fit in it.`] };
    const head = new HelpReader(data, at);
    head.group('Header', undefined, () => {
        head.u16('Signature', 'Magic', {
            show: (v) => (v === 0x506c ? 'lP (SHG)' : 'lp (MRB)'),
            note: 'The letters lP for one picture (SHG), lp for one at several resolutions (MRB). Some MRB files say lP.',
        });
        head.fields.at(-1)!.raw = h(magic, 4);
        head.u16('Pictures', 'NumberOfPictures', { note: 'More than 1 for the same picture made for several kinds of screen: WinHelp shows the one that fits best.' });
        for (let i = 0; i < count; i++) head.u32(`Picture ${i + 1} at`, `PictureOffset[${i}]`, { note: 'Counted from the signature.' });
        return plural(count, 'picture');
    });
    const fields = head.fields;
    for (let i = 0; i < count; i++) {
        const p = at + b.u32(at + 4 + i * 4);
        const name = count > 1 ? `${what}, picture ${i + 1}` : what;
        if (p + 2 > end) {
            problems.push(`${name} is said to be past the end of what holds it.`);
            continue;
        }
        const type = data[p];
        const packing = data[p + 1];
        if (!KINDS[type] || packing > 3) {
            problems.push(`${name} is of kind ${type}, packed by method ${packing}, which Windows Help doesn’t have.`);
            fields.push(field(`Picture ${i + 1}`, p, 2, `kind ${type}, packing ${packing}`));
            continue;
        }
        const r = new HelpReader(data, p);
        const children = r.fields;
        r.u8('Kind', 'PictureType', { show: (v) => `${v}: ${KINDS[v]}`, note: '5 for a bitmap in a screen’s own form, 6 for a DIB, 8 for a metafile (a list of drawing commands).' });
        r.u8('Packing', 'PackingMethod', {
            show: (v) => `${v}: ${PACKING[v]}`,
            note: 'How its data is packed. In runs, a byte says how many times to repeat the next one, or with its top bit set how many bytes come as they are.',
        });
        const packedNote = 'How big its data is in the file.';
        const spots = 'How big its hotspots are in the file: 0 when it has none.';
        /** Where its data and its hotspots are, counted from its kind. */
        const places = () => {
            const [d, s] = [
                r.u32('Data at', 'CompressedOffset', { note: 'Counted from the picture’s kind.' }),
                r.u32('Hotspots at', 'HotspotOffset', { note: 'Counted from the picture’s kind: 0 when it has none.' }),
            ];
            return [p + d, p + s];
        };
        let picture: HelpPicture;
        let dataAt: number;
        let packedSize: number;
        let hotspotSize: number;
        let hotspotAt: number;
        if (type === 8) {
            const mode = r.packed('word', 'Mapping mode', 'MappingMode', {
                show: (v) => (MAPPING[v] ? `${v}: ${MAPPING[v]}, ${MAPPING_NOTES[v]}` : v),
                note: 'What its measures are in, by Windows’ number for it.',
            });
            const width = r.u16('Width', 'Width');
            const height = r.u16('Height', 'Height');
            const size = r.packed('unsigned long', 'Size unpacked', 'DecompressedSize', { show: bytesLabel, note: 'How big its data is once unpacked.' });
            packedSize = r.packed('unsigned long', 'Size packed', 'CompressedSize', { show: bytesLabel, note: packedNote });
            hotspotSize = r.packed('unsigned long', 'Hotspots’ size', 'HotspotSize', { show: bytesLabel, note: spots });
            [dataAt, hotspotAt] = places();
            picture = { kind: 'metafile', width, height, about: `metafile, mapping mode ${mode}`, inch: UNITS_PER_INCH[mode] ?? 2540, hotspots: [] };
            const raw = unpack(data.subarray(dataAt, Math.min(end, dataAt + packedSize)), packing, Math.min(size || MOST, MOST));
            if (dataAt + packedSize > end) problems.push(`${name}’s data runs past the end of what holds it.`);
            picture.file = placeable(raw, width, height, picture.inch);
            picture.drawing = drawer.draw(picture.file) ?? undefined;
            if (!picture.drawing && raw.length) problems.push(`${name} is a metafile that can’t be drawn, or draws nothing.`);
        } else {
            const dots = { show: (v: number) => `${n(v)} dots per inch` };
            r.packed('unsigned long', 'Resolution across', 'Xdpi', { ...dots, note: 'The screen it was made for, so that it can be scaled to another.' });
            r.packed('unsigned long', 'Resolution down', 'Ydpi', dots);
            r.packed('word', 'Planes', 'Planes', { note: '1, but for bitmaps made for screens that kept each bit of a pixel apart.' });
            const bits = r.packed('word', 'Bits per pixel', 'BitCount', { show: (v) => (v <= 8 ? `${v} (${n(2 ** v)} colors)` : v) });
            const width = r.packed('unsigned long', 'Width', 'Width', { show: (v) => plural(v, 'pixel') });
            const height = r.packed('unsigned long', 'Height', 'Height', { show: (v) => plural(v, 'pixel') });
            const used = r.packed('unsigned long', 'Colors used', 'ColorsUsed', { show: (v) => v || 'all there can be', note: 'How many colors follow: 0 for as many as its bits per pixel allow.' });
            const important = r.packed('unsigned long', 'Colors important', 'ColorsImportant', {
                show: (v) => (v === 1 ? '1: white is see-through' : n(v)),
                note: '1 marks a picture whose white lets the window’s background show.',
            });
            packedSize = r.packed('unsigned long', 'Size packed', 'CompressedSize', { show: bytesLabel, note: packedNote });
            hotspotSize = r.packed('unsigned long', 'Hotspots’ size', 'HotspotSize', { show: bytesLabel, note: spots });
            [dataAt, hotspotAt] = places();
            const colors = bits <= 8 ? used || 1 << bits : used;
            const transparent = important === 1;
            picture = { kind: 'bitmap', width, height, about: `${bits <= 8 ? `${colors} colors` : `${bits}-bit`}${transparent ? ', white see-through' : ''}`, hotspots: [] };
            // A DIB's colors follow its header; a DDB has none, and is black and white.
            const palette = type === 6 ? data.subarray(r.at, Math.min(end, r.at + colors * 4)) : Uint8Array.of(0, 0, 0, 0, 255, 255, 255, 0);
            if (type === 6) {
                if (palette.length) {
                    const table = dibColors(data, r.at, Math.floor(palette.length / 4), false);
                    children.push({ ...table, length: palette.length, term: 'palette', ...(!budget.open && { children: undefined }) });
                }
                r.at += palette.length;
            }
            const stride = Math.floor((width * bits + 31) / 32) * 4;
            const need = stride * height;
            if (width <= 0 || height <= 0 || ![1, 4, 8, 16, 24, 32].includes(bits)) problems.push(`${name} says it’s ${width} × ${height} at ${bits} bits a pixel, which can’t be drawn.`);
            else if (need > MOST) problems.push(`${name} says it’s ${width.toLocaleString('en-US')} × ${height.toLocaleString('en-US')}: more than is drawn here.`);
            else {
                let pixels = unpack(data.subarray(dataAt, Math.min(end, dataAt + packedSize)), packing, Math.min(type === 5 ? Math.ceil((width * bits) / 16) * 2 * height : need, MOST));
                if (dataAt + packedSize > end) problems.push(`${name}’s data runs past the end of what holds it.`);
                if (type === 5) {
                    // A DDB's rows are padded to 2 bytes: to 4, as a DIB's.
                    const from = Math.ceil((width * bits) / 16) * 2;
                    const dib = new Uint8Array(need);
                    for (let y = 0; y < height; y++) dib.set(pixels.subarray(y * from, Math.min(pixels.length, (y + 1) * from)), y * stride);
                    pixels = dib;
                }
                if (pixels.length < need) problems.push(`${name} unpacks to ${bytesLabel(pixels.length)}, short of the ${bytesLabel(need)} its pixels take: the rest is drawn black.`);
                const header = new Uint8Array(40);
                const v = new DataView(header.buffer);
                v.setUint32(0, 40, true);
                v.setInt32(4, width, true);
                v.setInt32(8, height, true);
                v.setUint16(12, 1, true);
                v.setUint16(14, bits, true);
                v.setUint32(20, need, true);
                v.setUint32(32, palette.length / 4, true);
                const dib = new Uint8Array(40 + palette.length + need);
                dib.set(header);
                dib.set(palette, 40);
                dib.set(pixels.subarray(0, need), 40 + palette.length);
                const drawn = decodeDib(dib, 0, dib.length, false);
                if ('problem' in drawn) problems.push(`${name} can’t be drawn: ${drawn.problem}.`);
                else picture.rgba = drawn.rgba;
                // As a .bmp: the 14-byte file header, then the DIB.
                const file = new Uint8Array(14 + dib.length);
                const f = new DataView(file.buffer);
                file.set([0x42, 0x4d]);
                f.setUint32(2, file.length, true);
                f.setUint32(10, 14 + 40 + palette.length, true);
                file.set(dib, 14);
                picture.file = file;
            }
        }
        // The header's fields go under the picture; its data and hotspots are where they are, after it.
        const own: Field = { ...field(`Picture ${i + 1}`, p, r.at - p, `${picture.width} × ${picture.height}, ${picture.about}`), children };
        const after: Field[] = [];
        if (dataAt >= at && dataAt < end)
            after.push(
                field(
                    `Picture ${i + 1}’s data`,
                    dataAt,
                    Math.min(end, dataAt + packedSize) - dataAt,
                    `${bytesLabel(packedSize)}, ${PACKING[packing]}`,
                    type === 8
                        ? 'Its drawing commands, as a .wmf file has them after its header.'
                        : `Its pixels, the bottom row first, each row filled out to a multiple of ${type === 5 ? 2 : 4} bytes.`
                )
            );
        // The hotspots: a header, each one's kind and rectangle, data for macros, then each one's name and target.
        if (hotspotSize && hotspotAt > p && hotspotAt + 7 <= end) {
            const stop = Math.min(end, hotspotAt + hotspotSize);
            const list = new HelpReader(data, hotspotAt);
            const strings: Field[] = [];
            list.u8('Always 1', 'Always1');
            const count = list.u16('Hotspots', 'NumberOfHotspots');
            const macros = list.u32('Macros’ size', 'SizeOfMacroData', { show: bytesLabel, note: 'How big the macros’ data, after the places, is.' });
            let s = hotspotAt + 7 + count * 15 + macros;
            for (let k = 0; k < count && hotspotAt + 7 + k * 15 + 15 <= end; k++) {
                const o = hotspotAt + 7 + k * 15;
                const nameEnd = data.indexOf(0, s);
                const targetEnd = nameEnd < 0 ? -1 : data.indexOf(0, nameEnd + 1);
                if (targetEnd < 0 || targetEnd >= Math.min(end, hotspotAt + hotspotSize)) {
                    problems.push(`${name}’s hotspots run past the end of where they are.`);
                    break;
                }
                const spot: Hotspot = {
                    kind: HOTSPOTS[data[o]] ?? `kind 0x${data[o].toString(16)}`,
                    code: data[o],
                    hash: b.u32(o + 11),
                    x: b.u16(o + 3),
                    y: b.u16(o + 5),
                    width: b.u16(o + 7),
                    height: b.u16(o + 9),
                    name: textOf(data.subarray(s, nameEnd)),
                    target: textOf(data.subarray(nameEnd + 1, targetEnd)),
                };
                picture.hotspots.push(spot);
                if (budget.open && list.at === o) {
                    list.group(`Hotspot ${k + 1}`, `Hotspot[${k}]`, () => {
                        list.u8('Kind', 'id0', { hex: true, show: undefined, note: 'What a click on it does.' });
                        const kind = list.fields.at(-1)!;
                        kind.value = `${kind.raw}: ${spot.kind}`;
                        list.u8('Drawn', 'id1', {
                            show: (v) => (v === 4 ? '4: not drawn' : v === 0 ? '0: with a line around it' : v),
                            note: '4 for one that can’t be seen until the pointer is over it.',
                        });
                        list.u8('Zero', 'id2');
                        const px = { show: (v: number) => plural(v, 'pixel') };
                        list.u16('Left', 'x', px);
                        list.u16('Top', 'y', px);
                        list.u16('Width', 'w', px);
                        list.u16('Height', 'h', px);
                        list.u32(spot.code >= 0xe2 && spot.code <= 0xe7 ? 'Leads to' : 'Number', 'hash_or_macrodataindex', {
                            hex: true,
                            note: 'For a jump or a popup, the topic’s context name, as a hash. Otherwise 1, or where its data is.',
                        });
                        if (spot.code >= 0xe2 && spot.code <= 0xe7) refs.add(list.fields.at(-1)!, 'hash', spot.hash);
                        return `${spot.kind}: ${spot.target}`;
                    });
                    const t = new HelpReader(data, s);
                    t.string(`Hotspot ${k + 1}’s name`, `StringData[${k}].HotspotName`, targetEnd + 1, 'What the Hotspot Editor calls it.');
                    t.string(
                        `Hotspot ${k + 1}’s target`,
                        `StringData[${k}].ContextNameOrMacro`,
                        targetEnd + 1,
                        spot.code === 0xc8 || spot.code === 0xcc ? 'The macro it runs.' : 'The context name of the topic it leads to, then > and a window, and @ and a file, when it’s elsewhere.'
                    );
                    strings.push(...t.fields);
                }
                s = targetEnd + 1;
            }
            const inside = [...list.fields];
            const stringsAt = hotspotAt + 7 + count * 15 + macros;
            if (macros && list.at === hotspotAt + 7 + count * 15 && stringsAt <= stop)
                inside.push(field('Macros’ data', list.at, macros, bytesLabel(macros), 'Each macro again, for the hotspots that run one.', 'MacroData'));
            inside.push(...strings);
            // What isn't listed one by one, or isn't pointed to.
            const last = inside.at(-1)!;
            const done = last.offset + last.length;
            if (done < stop)
                inside.push(
                    picture.hotspots.length < count || strings.length < picture.hotspots.length * 2
                        ? notBrokenDown(done, stop - done, bytesLabel(stop - done))
                        : field('Unused', done, stop - done, bytesLabel(stop - done))
                );
            after.push({
                ...field(
                    `Picture ${i + 1}’s hotspots`,
                    hotspotAt,
                    stop - hotspotAt,
                    n(picture.hotspots.length),
                    'The places on it that lead somewhere: each one’s kind and place, then each one’s name and target.'
                ),
                children: inside,
            });
        }
        pictures.push(picture);
        fields.push(own, ...after);
    }
    return { pictures, fields, problems };
}

/** A picture's data unpacked: LZ77, then runs, as its packing says. */
function unpack(packed: Uint8Array, packing: number, limit: number): Uint8Array {
    // Packed both ways, LZ77 unpacks to the runs, which unpack to the picture: the limit is on the picture.
    const lz = packing & 2 ? unpackHelp(packed, packing & 1 ? MOST : limit).data : packed;
    return packing & 1 ? unpackRuns(lz, limit) : lz.subarray(0, limit);
}
