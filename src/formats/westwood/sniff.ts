import { Bytes } from '../../core/bytes';
import { westwoodRle } from './compression';
import { pakLayout } from './pak-layout';
import { tdTileCount } from './templates';

/**
 * Cheap checks for Westwood's asset formats. These run on every file inside an
 * archive whose name isn't known, so each one only reads a header.
 */

/** 256 colors of 6-bit RGB: 768 bytes, every value under 64. */
export function sniffPal(data: Uint8Array): boolean {
    return data.length === 768 && data.every((v) => v < 64);
}

export const SHP_FORMAT_LCW = 0x80;
export const SHP_FORMAT_XOR_LCW = 0x40;
export const SHP_FORMAT_XOR_PREV = 0x20;

/** TD/RA sprites: a 14-byte header, then (frames + 2) offsets whose last real one is the end of the file. */
export function sniffShpTd(data: Uint8Array): boolean {
    const b = new Bytes(data);
    const frames = b.u16(0);
    const width = b.u16(6);
    const height = b.u16(8);
    if (frames === 0 || frames > 4096 || width === 0 || height === 0 || width * height > 1 << 20) return false;
    const table = 14 + (frames + 2) * 8;
    if (table > data.length) return false;
    let previous = 0;
    for (let i = 0; i <= frames; i++) {
        const raw = b.u32(14 + i * 8);
        const offset = raw & 0xffffff;
        const format = raw >>> 24;
        if (i < frames && format !== SHP_FORMAT_LCW && format !== SHP_FORMAT_XOR_LCW && format !== SHP_FORMAT_XOR_PREV) return false;
        if (offset < previous || offset > data.length) return false;
        if (i === 0 && offset !== table && offset !== table + 768) return false;
        previous = offset;
    }
    return true;
}

/**
 * Dune II-style sprites (TD and RA keep their mouse cursors in this format): a
 * frame count, then offsets counted from byte 2, the last real one being the
 * end of the file. Offsets are 2 bytes each in Dune II, 4 in C&C.
 */
export function shpD2Offsets(data: Uint8Array): number[] | null {
    const b = new Bytes(data);
    const frames = b.u16(0);
    if (frames === 0 || data.length < 6) return null;
    const wide = b.u16(4) === 0;
    const size = wide ? 4 : 2;
    if (2 + (frames + 1) * size > data.length) return null;
    const raw: number[] = [];
    for (let i = 0; i <= frames; i++) raw.push(wide ? b.u32(2 + i * size) : b.u16(2 + i * size));
    // Offsets count from the start of the file (Dune II's own sprites) or from just after the frame count
    // (TD's and RA's cursors): whichever puts the last one exactly at the end of the file.
    const base = raw[frames] === data.length ? 0 : raw[frames] + 2 === data.length ? 2 : -1;
    if (base < 0) return null;
    const offsets = raw.map((o) => o + base);
    if (offsets[0] < 2 + (frames + 1) * size) return null;
    for (let i = 0; i < frames; i++) {
        const at = offsets[i];
        // Each frame: flags, slices, width, height, then its own size. Offsets needn't be in order:
        // identical frames point at the same data.
        const size = b.u16(at + 6);
        if (b.u16(at + 3) === 0 || b.u8(at + 5) === 0 || size < 10 || at + size > data.length) return null;
    }
    return offsets;
}

export function sniffShpD2(data: Uint8Array): boolean {
    return shpD2Offsets(data) !== null;
}

/** Westwood PAK archives: offsets and DOS names, the first file starting right where they end. */
export function sniffPak(data: Uint8Array): boolean {
    return pakLayout(data) !== null;
}

/** TS/RA2 sprites: a zero word, the canvas size and frame count, then 24-byte frame headers. */
export function sniffShpTs(data: Uint8Array): boolean {
    const b = new Bytes(data);
    if (data.length < 8 || b.u16(0) !== 0) return false;
    const width = b.u16(2);
    const height = b.u16(4);
    const frames = b.u16(6);
    // An empty sprite: 0 × 0, with only blank frames (their offsets are leftover memory).
    if (width === 0 && height === 0) return frames > 0 && data.length === 8 + frames * 24 && Array.from({ length: frames }, (_, i) => b.u32(8 + i * 24 + 4)).every((wh) => wh === 0);
    if (frames === 0 || width === 0 || height === 0 || width > 2048 || height > 2048 || 8 + frames * 24 > data.length) return false;
    for (let i = 0; i < frames; i++) {
        const at = 8 + i * 24;
        const x = b.u16(at);
        const y = b.u16(at + 2);
        const w = b.u16(at + 4);
        const h = b.u16(at + 6);
        const offset = b.u32(at + 20);
        if (x + w > width || y + h > height || offset > data.length) return false;
        if (offset !== 0 && offset < 8 + frames * 24) return false;
    }
    return true;
}

/** Audio: a 12-byte header, then chunks that each start with the marker 0x0000DEAF. */
export function sniffAud(data: Uint8Array): boolean {
    const b = new Bytes(data);
    const rate = b.u16(0);
    const compression = b.u8(11);
    // Compression 0, plain PCM, stores each chunk as it plays: the first chunk's two sizes match.
    const plain = compression === 0 && b.u16(12) === b.u16(14) && b.u16(12) > 0;
    return data.length > 20 && rate >= 4000 && rate <= 48000 && b.u8(10) <= 3 && (compression === 1 || compression === 33 || compression === 99 || plain) && b.u32(16) === 0xdeaf;
}

/**
 * 320 × 200 pictures: a 10-byte header (the file size, compression 0 to 4, the
 * decoded size, the palette size), the palette, then the picture. The decoded
 * size says which machine: 64,000 bytes on the PC (with a 768-byte palette or
 * none), 40,000 or 40,064 on the Amiga (five bit planes, 64-byte palettes).
 * Any other size is a file packed in the same way (Lands of Lore's sprites,
 * named .cmp: a whole Dune II sprite file, compressed).
 */
export function cpsKind(data: Uint8Array): 'pc' | 'amiga' | 'packed' | null {
    if (data.length <= 10) return null;
    const b = new Bytes(data);
    const compression = b.u16(2);
    const decoded = b.u32(4);
    const paletteSize = b.u16(8);
    // The size doesn't count itself (types 0 and 4, the ones checked; the older types aren't known to differ, but might).
    const sized = b.u16(0) + 2 === data.length || (compression >= 1 && compression <= 3 && b.u16(0) === data.length);
    if (!sized || compression > 4 || 10 + paletteSize > data.length) return null;
    if (decoded === 64000 && (paletteSize === 0 || paletteSize === 768)) return 'pc';
    if ((decoded === 40000 || decoded === 40064) && paletteSize % 64 === 0 && paletteSize <= 256) return 'amiga';
    // A packed file: no palette (or a PC one), something to unpack, and not unpacking to more than LCW at its best could
    // (about 64 times the data) or than the app would hold.
    const stored = data.length - 10 - paletteSize;
    if ((paletteSize === 0 || paletteSize === 768) && decoded > 0 && decoded <= 1 << 22 && (compression === 0 ? decoded === stored : decoded <= stored * 64)) return 'packed';
    return null;
}

/**
 * The older CMP pictures (A Nightmare on Elm Street, DragonStrike): the file
 * size, a type byte (1 and 2: 4-bit RLE across and down; 3: 8-bit LZW-12;
 * 4: 8-bit RLE; 6: 8-bit LZW-14), and for the LZW types the decoded size,
 * always 64,000. Then the picture, 320 × 200.
 * See https://moddingwiki.shikadi.net/wiki/Westwood_CMP_Format.
 */
export const CMP_TYPES: Record<number, { bits: 4 | 8; method: 'rle' | 'lzw12' | 'lzw14'; down?: boolean; littleEndian?: boolean; header: number }> = {
    1: { bits: 4, method: 'rle', littleEndian: true, header: 3 },
    2: { bits: 4, method: 'rle', littleEndian: true, down: true, header: 3 },
    3: { bits: 8, method: 'lzw12', header: 5 },
    4: { bits: 8, method: 'rle', header: 3 },
    6: { bits: 8, method: 'lzw14', header: 5 },
};

export function sniffCmp(data: Uint8Array): boolean {
    if (data.length < 6) return false;
    const b = new Bytes(data);
    const type = CMP_TYPES[data[2]];
    if (!type) return false;
    // The size counts what follows it (and for type 4, one byte less again).
    if (b.u16(0) + 2 !== data.length && !(data[2] === 4 && b.u16(0) + 3 === data.length)) return false;
    if (type.method !== 'rle') return b.u16(3) === 64000;
    // RLE has nothing else to check, so decode it: exactly a picture, from (nearly) all of the data.
    const picture = type.bits === 4 ? 32000 : 64000;
    const info = { read: 0, ended: false, badRefs: 0 };
    const out = new Uint8Array(picture + 1);
    return westwoodRle(data, out, type.littleEndian === true, type.header, info) === picture && info.read >= data.length - 1;
}

export function sniffCps(data: Uint8Array): boolean {
    return cpsKind(data) !== null;
}

/** Video: an IFF "FORM" of type "WVQA". */
export function sniffVqa(data: Uint8Array): boolean {
    const b = new Bytes(data);
    return b.ascii(0, 4) === 'FORM' && b.ascii(8, 4) === 'WVQA';
}

export interface TilesLayout {
    game: 'td' | 'ra';
    width: number;
    height: number;
    count: number;
    mapWidth: number;
    mapHeight: number;
    icons: number;
    map: number;
    trans: number;
    colorMap: number;
}

/**
 * Terrain tile sets: tile size and count, then offsets. TD's header is 32 bytes
 * and has the file size at 8; RA's is 40 and has it at 12. Tiles come straight
 * after the header, then the map.
 */
export function tilesLayout(data: Uint8Array): TilesLayout | null {
    const b = new Bytes(data);
    const width = b.u16(0);
    const height = b.u16(2);
    const count = b.u16(4);
    if (width === 0 || height === 0 || width > 64 || height > 64 || count === 0) return null;
    const ra = b.u32(12) === data.length && b.u32(16) === 40;
    const td = b.u32(8) === data.length && b.u32(12) === 32;
    if (!ra && !td) return null;
    const layout: TilesLayout = ra
        ? { game: 'ra', width, height, count, mapWidth: b.u16(8), mapHeight: b.u16(10), icons: 40, trans: b.u32(28), colorMap: b.u32(32), map: b.u32(36) }
        : { game: 'td', width, height, count, mapWidth: 0, mapHeight: 0, icons: 32, trans: b.u32(24), colorMap: 0, map: b.u32(28) };
    const { icons, map, trans } = layout;
    if (map < icons || (map - icons) % (width * height) !== 0 || map + count > data.length || trans < map || trans > data.length) return null;
    return layout;
}

/** Dune II's mentat encyclopedia: an IFF "FORM" of type "MENT", its topics first. */
export function sniffMentat(data: Uint8Array): boolean {
    const b = new Bytes(data);
    return data.length > 20 && b.ascii(0, 4) === 'FORM' && b.ascii(8, 4) === 'MENT' && b.ascii(12, 4) === 'NAME';
}

/** Dune II's map tiles: an IFF "FORM" of type "ICON". */
export function sniffIcnD2(data: Uint8Array): boolean {
    const b = new Bytes(data);
    return data.length > 20 && b.ascii(0, 4) === 'FORM' && b.ascii(8, 4) === 'ICON' && b.ascii(12, 4) === 'SINF';
}

/** No more groups than this are looked at to recognize an ICON.MAP (the game's has 26). */
const ICON_MAP_MAX_GROUPS = 4096;

/**
 * Dune II's ICON.MAP, which has no signature: 16-bit words, the first the
 * number of index entries (the groups and an end marker), then where each
 * group starts, in words. The first group starts right after the index, and
 * each starts no earlier than the one before, inside the file. Returns where
 * each group starts, or what doesn't fit.
 */
export function iconMapIndex(data: Uint8Array): { count: number; starts: number[] } | string {
    const words = data.length >> 1;
    const word = (i: number) => data[i * 2] | (data[i * 2 + 1] << 8);
    const count = word(0);
    if (words < 4) return `It's ${data.length} bytes, too short for an index and a group.`;
    if (count < 2 || count > ICON_MAP_MAX_GROUPS) return `Its first word, the number of index entries, is ${count.toLocaleString('en-US')}.`;
    if (count >= words) return `Its index of ${count.toLocaleString('en-US')} entries runs past the end of the file.`;
    if (word(1) !== count + 1) return `The first group should start right after the index, at word ${count + 1}, but it starts at ${word(1)}.`;
    const starts: number[] = [];
    for (let g = 1; g < count; g++) {
        const at = word(g);
        if (at > words) return `Group ${g} starts at word ${at.toLocaleString('en-US')}, past the end of the file.`;
        if (starts.length && at < starts[starts.length - 1]) return `Group ${g} starts at word ${at}, before group ${g - 1}.`;
        starts.push(at);
    }
    return { count, starts };
}

/** By content alone, it takes more: at least two groups, and the 0 that ends the index (which the game doesn't read, but its file has). */
export function sniffIconMap(data: Uint8Array): boolean {
    const index = iconMapIndex(data);
    return typeof index !== 'string' && index.count >= 3 && data[index.count * 2] === 0 && data[index.count * 2 + 1] === 0;
}

export function sniffTiles(data: Uint8Array): boolean {
    return tilesLayout(data) !== null;
}

/** A TD map grid's size: 64 × 64 cells, 2 bytes each. */
const TD_MAP_BYTES = 64 * 64 * 2;

/**
 * TD map grids: 64 × 64 cells of template and tile; 0xFF (or template 0) is
 * clear ground. Every cell's template must be one TD has, or clear. Then
 * either some of the grid is 0xFF, or every cell names a tile its template has.
 *
 * - Westwood's maps clear the cells outside the playable area with 0xFF (all 98
 *   the games ship, 2,033 cells at the least), where plain text has none to
 *   give. Which tile a cell names is then left to the reader, which says when
 *   one is out of range: SCB07EC.BIN, a Nod mission, has the text "0,,Mar"
 *   written over three cells outside its playable area.
 * - Maps from the Remastered Collection's editor (its COMMUNITY folder) clear
 *   them with template 0 instead, and may have no 0xFF at all; every one of
 *   their tiles fits. Text can't pass that (its bytes name tiles 32 and up; no
 *   template has more than 48), and some cell has to be terrain other than
 *   clear, so a file of zeros isn't taken for a map.
 */
export function sniffMapTd(data: Uint8Array): boolean {
    if (data.length !== TD_MAP_BYTES) return false;
    let ff = false;
    let fits = true;
    let terrain = false;
    for (let i = 0; i < data.length; i += 2) {
        const template = data[i];
        if (template === 0xff) {
            ff = true;
            continue;
        }
        const count = tdTileCount(template);
        if (count === null) return false;
        if (data[i + 1] >= count) fits = false;
        if (template !== 0) terrain = true;
    }
    return ff || (fits && terrain);
}

/**
 * The three WSA headers, by where their fields sit. C&C (and Kyrandia) put the
 * animation's place on screen after the count; Dune II has no place, and
 * version 1.00 no flags either (so never a palette).
 */
export const WSA_HEADERS = {
    cnc: { size: 14, x: 2, y: 4, width: 6, height: 8, delta: 10, flags: 12, name: 'C&C, Kyrandia' },
    'dune2-107': { size: 10, x: -1, y: -1, width: 2, height: 4, delta: 6, flags: 8, name: 'Dune II 1.07' },
    'dune2-100': { size: 8, x: -1, y: -1, width: 2, height: 4, delta: 6, flags: -1, name: 'Dune II 1.00' },
} as const;
export type WsaVersion = keyof typeof WSA_HEADERS;

export interface WsaLayout {
    version: WsaVersion;
    frames: number;
    width: number;
    height: number;
    x: number;
    y: number;
    /** The delta buffer the header asks for (37 bytes short of what the game allocates). */
    largest: number;
    flags: number;
    palette: boolean;
    /** Where the offset table starts and ends. */
    table: number;
    tableEnd: number;
    /** Frame count + 2 offsets, the palette's 768 bytes added (an offset of 0 stays 0). */
    offsets: number[];
    loops: boolean;
}

/**
 * A WSA's layout, or null if the bytes don't make one: a header (frame count,
 * size, the largest delta, maybe a place and flags), then frame count + 2
 * offsets. The first frame starts right after the offsets (and palette), each
 * frame starts where the last ends, and the last ends at the end of the file.
 */
export function wsaLayout(data: Uint8Array): WsaLayout | null {
    for (const version of Object.keys(WSA_HEADERS) as WsaVersion[]) {
        const layout = wsaAs(data, version);
        if (layout) return layout;
    }
    return null;
}

function wsaAs(data: Uint8Array, version: WsaVersion): WsaLayout | null {
    const h = WSA_HEADERS[version];
    const b = new Bytes(data);
    if (data.length < h.size) return null;
    const frames = b.u16(0);
    const width = b.u16(h.width);
    const height = b.u16(h.height);
    const flags = h.flags < 0 ? 0 : b.u16(h.flags);
    if (frames === 0 || frames > 4096 || width === 0 || height === 0 || width > 640 || height > 480 || flags > 3) return null;
    const tableEnd = h.size + (frames + 2) * 4;
    // Bit 0: a palette follows the offsets. Bit 1: the first frame is a delta over a picture from elsewhere (WSA.CPP reads no others).
    const palette = (flags & 1) !== 0;
    const shift = palette ? 768 : 0;
    if (tableEnd + shift > data.length) return null;
    const offsets: number[] = [];
    for (let i = 0; i < frames + 2; i++) {
        const raw = b.u32(h.size + i * 4);
        offsets.push(raw === 0 ? 0 : raw + shift);
    }
    // The last real offset is the end of the file: the one after the frames when the animation doesn't loop (then 0),
    // the one after that when it does (with the loop frame between).
    const loops = offsets[frames + 1] !== 0;
    const end = loops ? offsets[frames + 1] : offsets[frames];
    if (end !== data.length) return null;
    // The first frame may be missing (a delta onto the last frame of the animation before); otherwise it starts right
    // after the table, and each frame where the one before ends.
    let previous = tableEnd + shift;
    const first = offsets[0] === 0 ? 1 : 0;
    if (offsets[first] !== previous) return null;
    for (let i = first; i <= frames + (loops ? 1 : 0); i++) {
        if (offsets[i] < previous || offsets[i] > data.length) return null;
        previous = offsets[i];
    }
    return {
        version,
        frames,
        width,
        height,
        x: h.x < 0 ? 0 : b.u16(h.x),
        y: h.y < 0 ? 0 : b.u16(h.y),
        largest: b.u16(h.delta),
        flags,
        palette,
        table: h.size,
        tableEnd,
        offsets,
        loops,
    };
}

export function sniffWsa(data: Uint8Array): boolean {
    return wsaLayout(data) !== null;
}

/** ZSoft PCX: manufacturer 10, a known version, RLE encoding. */
export function sniffPcx(data: Uint8Array): boolean {
    return data.length > 128 && data[0] === 0x0a && [0, 2, 3, 4, 5].includes(data[1]) && data[2] === 1 && [1, 2, 4, 8].includes(data[3]);
}

/**
 * Westwood fonts: the file size, then (for TD/RA's format) 0x0500 and offsets
 * to the info, glyph offset, width, data and height blocks.
 */
export function sniffFont(data: Uint8Array): boolean {
    const b = new Bytes(data);
    // 0, 5 in TD and RA (4 bits a pixel); 2, 0 in TS (8 bits).
    const kind = (b.u8(2) === 0 && b.u8(3) === 5) || (b.u8(2) === 2 && b.u8(3) === 0);
    if (b.u16(0) !== data.length || !kind || b.u16(4) !== 14) return false;
    const blocks = [b.u16(6), b.u16(8), b.u16(10), b.u16(12)];
    return blocks.every((o) => o >= 20 && o < data.length);
}

/** VQA palette blending tables: a count, then that many triangular 256 × 256 tables. */
export const VQP_TABLE = (256 * 257) / 2;

export function sniffVqp(data: Uint8Array): boolean {
    const count = new Bytes(data).u32(0);
    return count > 0 && count < 256 && data.length === 4 + count * VQP_TABLE;
}

/** A TD blending table's size: a color for each pair of 256 colors. */
export const BLEND_TABLE = 256 * 256;

/**
 * TD's blending tables (.pal, 64 KB): the color halfway between each pair of colors, as a 256 × 256 grid. The blend of
 * a and b is the blend of b and a, so the grid is the same flipped across its diagonal (all 32,640 pairs, in every
 * table the game ships), which no other file of this size is by chance. A color blended with itself is itself, or a
 * lower color that's the same (the search keeps the first match). One color everywhere (a file of zeros) blends nothing.
 */
export function sniffBlendTable(data: Uint8Array): boolean {
    if (data.length !== BLEND_TABLE) return false;
    for (let a = 0; a < 256; a++) {
        if (data[a * 257] > a) return false;
        for (let b = 0; b < a; b++) if (data[a * 256 + b] !== data[b * 256 + a]) return false;
    }
    return data.some((v) => v !== data[0]);
}

/** Mostly printable bytes and no NULs: INI files, mission scripts, credits. */
export function sniffText(data: Uint8Array): boolean {
    if (data.length === 0) return false;
    const sample = data.subarray(0, 4096);
    let printable = 0;
    for (const c of sample) {
        if (c === 0) return false;
        if (c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127) || c >= 128) printable++;
    }
    return printable / sample.length > 0.95;
}

/**
 * Text with a [section] line near the top, past any comments it opens with: TS's and RA2's art.ini start with 8 to
 * 15 kB of them. As the games (and ini-sections.ts) read it, a comment after the header is allowed: "[ROCK] ; Rocketeer".
 */
export function sniffIni(data: Uint8Array): boolean {
    if (!sniffText(data)) return false;
    let at = 0;
    while (at < data.length) {
        let c = at;
        while (c < data.length && (data[c] === 32 || data[c] === 9 || data[c] === 13)) c++;
        if (c < data.length && data[c] !== 10 && data[c] !== 0x3b) break;
        const next = data.indexOf(10, c);
        if (next < 0) return false;
        at = next + 1;
    }
    const head = new TextDecoder('latin1').decode(data.subarray(at, at + 4096));
    return /^\s*\[[^\]\r\n]+\][ \t]*(?:;[^\r\n]*)?\s*$/m.test(head);
}

/**
 * Westwood string tables (.eng, .ger, .fre): a 2-byte offset per string, then
 * the strings, each ending in a NUL. The first offset says how many there are.
 * Returns the offsets, or null if this isn't one.
 */
export function stringOffsets(data: Uint8Array): number[] | null {
    if (data.length < 3) return null;
    const first = data[0] | (data[1] << 8);
    if (first < 2 || first % 2 || first >= data.length) return null;
    const offsets: number[] = [];
    for (let i = 0; i < first; i += 2) {
        const offset = data[i] | (data[i + 1] << 8);
        // In order, and each string starts right after the one before ends.
        if (offset < (offsets.at(-1) ?? first) || offset >= data.length || (i > 0 && data[offset - 1] !== 0)) return null;
        offsets.push(offset);
    }
    let text = 0;
    for (let i = first; i < data.length; i++) if (data[i] === 0 || data[i] === 9 || data[i] === 10 || data[i] === 13 || data[i] >= 32) text++;
    // The last string ends the file (give or take padding): otherwise this is something else that happens to start like one.
    const last = data.indexOf(0, offsets[offsets.length - 1]);
    if (last < 0 || data.length - (last + 1) >= 16) return null;
    return text / (data.length - first) > 0.95 && data.indexOf(0, first) >= 0 ? offsets : null;
}

export function sniffStrings(data: Uint8Array): boolean {
    return stringOffsets(data) !== null;
}

/** RA's chronal vortex frames (HOLE0000.LUT…): 64 × 64 pixels of source x, source y and a shade under 16. */
export const VORTEX_SIZE = 64;

export function sniffVortex(data: Uint8Array): boolean {
    if (data.length !== VORTEX_SIZE * VORTEX_SIZE * 3) return false;
    for (let i = 0; i < data.length; i += 3) if (data[i] >= VORTEX_SIZE || data[i + 1] >= VORTEX_SIZE || data[i + 2] >= 16) return false;
    return true;
}

/**
 * TS and RA2 isometric tiles (.tem, .sno, .urb… in the theater archives): cells
 * across and down, then the size of a cell (48 × 24 in TS, 60 × 30 in RA2), then
 * an offset per cell (0: no tile there).
 */
export function tmpLayout(data: Uint8Array, allowEmpty = false): { across: number; down: number; width: number; height: number; offsets: number[] } | null {
    const b = new Bytes(data);
    if (data.length < 16) return null;
    const [across, down, width, height] = [b.u32(0), b.u32(4), b.u32(8), b.u32(12)];
    if (!((width === 48 && height === 24) || (width === 60 && height === 30)) || across === 0 || down === 0 || across * down > 400) return null;
    const table = 16 + across * down * 4;
    if (table > data.length) return null;
    const offsets = Array.from({ length: across * down }, (_, i) => b.u32(16 + i * 4));
    const tile = 52 + (width * height) / 2;
    // An empty one is valid (the editor's marble.mix has a few), but too plain to recognize by content.
    if ((!allowEmpty && offsets.every((o) => o === 0)) || offsets.some((o) => o !== 0 && (o < table || o + tile > data.length))) return null;
    return { across, down, width, height, offsets };
}

export function sniffTmp(data: Uint8Array): boolean {
    return tmpLayout(data) !== null;
}

/** TS and RA2 voxel models. */
export function sniffVxl(data: Uint8Array): boolean {
    return new Bytes(data).ascii(0, 16) === 'Voxel Animation\0';
}

/** TS and RA2 voxel animations: a name, frame and section counts, section names, then a 3 × 4 matrix per section per frame. */
export function hvaLayout(data: Uint8Array): { frames: number; sections: number } | null {
    const b = new Bytes(data);
    const [frames, sections] = [b.u32(16), b.u32(20)];
    // A few have no sections at all: just the 24-byte header.
    if (frames === 0 || frames > 10000 || sections > 256 || (sections === 0 && !/^[A-Za-z]:\\/.test(b.ascii(0, 3)))) return null;
    return data.length === 24 + sections * 16 + frames * sections * 48 ? { frames, sections } : null;
}

export function sniffHva(data: Uint8Array): boolean {
    return hvaLayout(data) !== null;
}

/** RIFF WAVE. */
export function sniffWav(data: Uint8Array): boolean {
    const b = new Bytes(data);
    return b.ascii(0, 4) === 'RIFF' && b.ascii(8, 4) === 'WAVE';
}

/** RA2's string tables (.csf). */
export function sniffCsf(data: Uint8Array): boolean {
    return new Bytes(data).ascii(0, 4) === ' FSC';
}

/** RA2's sound index (audio.idx); the sounds are in the .bag of the same name. */
export function sniffGaba(data: Uint8Array): boolean {
    const b = new Bytes(data);
    return b.ascii(0, 4) === 'GABA' && (b.u32(4) === 1 || b.u32(4) === 2) && data.length >= 12 + b.u32(8) * (b.u32(4) === 2 ? 36 : 32);
}

/** Bink video (RA2's movies): "BIK", or "KB2" for Bink 2 (the Remastered Collection's), then a revision letter. */
export function sniffBink(data: Uint8Array): boolean {
    const id = new Bytes(data).ascii(0, 3);
    return id === 'BIK' || id === 'KB2';
}

/**
 * TS and RA2 bitmap fonts at 1 bit a pixel: "fonT" (game.fnt), with a glyph
 * number for each of 65,536 code points, or "FoNt" (map.fnt), with a glyph for
 * each character from a first to a last.
 */
/**
 * Westwood's 1-bit fonts: where each header keeps its fields (-1: it has no
 * such field), how long the header is (the glyphs start there), and the
 * fields every known font has the same value in ([offset, value, name]).
 */
export const BITFONT = {
    // TS and RA2's Unicode fonts: the header, then the 65,536-entry character map.
    fonT: { width: 4, stride: 8, lines: 12, height: 16, glyphSize: 24, header: 28 + 65536 * 2, fixed: [] as [number, number, string][] },
    // RA2's map editor fonts.
    FoNt: {
        width: 4,
        stride: 8,
        lines: 12,
        height: 16,
        glyphSize: 24,
        header: 48,
        fixed: [
            [20, 1, 'value'],
            [28, 0x24, 'value'],
            [32, 0x30, 'value'],
            [36, 0, 'value'],
        ] as [number, number, string][],
    },
    // Nox's: no height of its own, and 16-bit first and last characters.
    tNoF: {
        width: 8,
        stride: 12,
        lines: 16,
        height: -1,
        glyphSize: 24,
        header: 36,
        fixed: [
            [4, 1, 'value'],
            [20, 1, 'value'],
            [28, 0, 'value'],
        ] as [number, number, string][],
    },
} as const;
export type BitFontKind = keyof typeof BITFONT;

/** Which 1-bit font this is, if its sizes fit: a glyph holds its width byte and rows, and the glyphs fit the file (anything after them is checked, not refused). */
export function bitFontKind(data: Uint8Array): BitFontKind | null {
    const b = new Bytes(data);
    const id = b.ascii(0, 4);
    if (id !== 'fonT' && id !== 'FoNt' && id !== 'tNoF') return null;
    const layout = BITFONT[id];
    if (data.length < layout.header) return null;
    const stride = b.u32(layout.stride);
    const lines = b.u32(layout.lines);
    const glyphSize = b.u32(layout.glyphSize);
    if (stride === 0 || lines === 0 || stride > 256 || lines > 1024 || glyphSize < 1 + stride * lines || glyphSize > 1 << 20) return null;
    const [first, last] = id === 'FoNt' ? [b.u32(40), b.u32(44)] : id === 'tNoF' ? [b.u16(32), b.u16(34)] : [0, 0];
    if (last < first || last > 0x10ffff) return null;
    const count = id === 'fonT' ? b.u32(20) : last - first + 1;
    return count > 0 && layout.header + count * glyphSize <= data.length ? id : null;
}

export function sniffUnicodeFont(data: Uint8Array): boolean {
    return bitFontKind(data) !== null;
}

/** TS and RA2's voxel lighting tables (voxels.vpl): a header, a palette, then a 256-color remap per lighting level. */
export function sniffVpl(data: Uint8Array): boolean {
    const b = new Bytes(data);
    const [start, end, sections] = [b.u32(0), b.u32(4), b.u32(8)];
    return start <= end && end < 256 && sections > 0 && sections <= 256 && data.length === 16 + 768 + sections * 256;
}

/**
 * Dune II's DUNE.CFG, which SETUP.EXE writes: 10 bytes, the first 8 each stored as (value + n) XOR 0xA5, n from 7 down
 * to 0; the language as it is; and a checksum, the sum of the 8 values XOR 0xA5 (OpenDUNE's Config_Read, src/config.c).
 */
export function duneCfgValues(data: Uint8Array): { values: number[]; checksum: number } | null {
    if (data.length !== 10) return null;
    const values = Array.from(data.subarray(0, 8), (v, i) => ((v ^ 0xa5) - (7 - i)) & 0xff);
    return { values, checksum: (values.reduce((s, v) => s + v, 0) & 0xff) ^ 0xa5 };
}

/**
 * DUNE.CFG by content: the mouse and memory settings 0 or 1, the language one of the five, and either the drivers in
 * Dune II's lists (14 for music and effects, 7 for voices) or the checksum good. So a file with a bad checksum, or one
 * naming a driver past the lists, is still read, and warned about.
 */
export function sniffDuneCfg(data: Uint8Array): boolean {
    const cfg = duneCfgValues(data);
    if (!cfg) return false;
    const [, music, sound, voice, mouse, xms] = cfg.values;
    if (mouse > 1 || xms > 1 || data[8] > 4) return false;
    return (music < 14 && sound < 14 && voice < 7) || cfg.checksum === data[9];
}

/** Dune II's OPTIONS.CFG: five 16-bit options, music, sounds, game speed (0 to 4), hints and auto-scroll, each on or off but the speed. */
export function sniffDuneOptions(data: Uint8Array): boolean {
    if (data.length !== 10) return false;
    const limits = [1, 1, 4, 1, 1];
    return limits.every((max, i) => data[i * 2 + 1] === 0 && data[i * 2] <= max);
}

/** Dune II's scripts: an IFF "FORM" of type "EMC2". */
export function sniffEmc(data: Uint8Array): boolean {
    const b = new Bytes(data);
    return data.length > 20 && b.ascii(0, 4) === 'FORM' && b.ascii(8, 4) === 'EMC2';
}

/** XMIDI music: an IFF "FORM" of type "XDIR" or "XMID", or a "CAT " of type "XMID". */
export function sniffXmi(data: Uint8Array): boolean {
    const b = new Bytes(data);
    const id = b.ascii(0, 4);
    const type = b.ascii(8, 4);
    return data.length > 20 && ((id === 'FORM' && (type === 'XDIR' || type === 'XMID')) || (id === 'CAT ' && type === 'XMID'));
}

/** TD's recorded games (RECORD.BIN): a 101-byte header, then a record of every frame. */
export const TD_RECORDING_HEADER = 101;
/** Each event as the 1995 game stores it: type, packed frame, player ID, then 7 bytes of data. */
export const TD_EVENT_SIZE = 13;
/** One past TD's last event type (LAST_EVENT in EVENT.H). */
const TD_EVENT_TYPES = 27;

/** Where one recorded frame's parts are. */
export interface RecordedFrame {
    index: number;
    start: number;
    /** The view's top left, as a COORDINATE: x in the low 16 bits, y in the high, in 256ths of a cell. */
    view: number;
    /** The selected objects, as TARGETs. */
    selected: number[];
    /** Where the event count is, or -1 for a frame without one (frame 0, and maybe the last). */
    eventsAt: number;
    events: number;
    end: number;
}

/**
 * Walks a TD recording, frame by frame, checking each against itself: the sum of the selected objects matches the one
 * stored, and every event is a type TD has, for the frame it's recorded in. Stops at the first frame that doesn't fit
 * (or the end of the file), and says why.
 */
export function walkTdRecording(data: Uint8Array, visit?: (frame: RecordedFrame) => void): { frames: number; events: number; end: number; problem?: string } {
    const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let at = TD_RECORDING_HEADER;
    let frames = 0;
    let events = 0;
    const stop = (problem: string) => ({ frames, events, end: at, problem: `Frame ${frames.toLocaleString('en-US')} (at byte ${at.toLocaleString('en-US')}) ${problem}` });
    if (data.length < TD_RECORDING_HEADER + 12)
        return { frames, events, end: Math.min(at, data.length), problem: `It's ${data.length.toLocaleString('en-US')} bytes, too short for the header and a frame.` };
    while (at < data.length) {
        if (at + 12 > data.length) return stop('is cut short: the view and selection need 12 bytes.');
        const view = v.getUint32(at, true);
        const count = v.getInt32(at + 4, true);
        const sum = v.getUint32(at + 8, true);
        if (count < 0 || at + 12 + count * 2 > data.length) return stop(`says ${count.toLocaleString('en-US')} objects are selected, more than the rest of the file holds.`);
        // A selection lists each object once, by its 16-bit TARGET: there can't be more of them than that. (Checked
        // before they're added up, which in a big file that isn't a recording would mean reading most of it.)
        if (count > 0x10000) return stop(`says ${count.toLocaleString('en-US')} objects are selected, more than the 65,536 a 16-bit TARGET can tell apart.`);
        let total = 0;
        for (let i = 0; i < count; i++) total = (total + v.getUint16(at + 12 + i * 2, true)) >>> 0;
        if (total !== sum) return stop(`has ${count.toLocaleString('en-US')} selected objects that add up to ${total}, not the ${sum} stored with them.`);
        // Listed only for a reader that wants each frame, and once they're known to add up: a sniffer walking a big file
        // that isn't one would otherwise build a list as long as the count it claims.
        const selected = visit ? Array.from({ length: count }, (_, i) => v.getUint16(at + 12 + i * 2, true)) : [];
        let end = at + 12 + count * 2;
        let eventsAt = -1;
        let n = 0;
        // Network games record no events for frame 0; the file can end after a frame's view and selection.
        if (frames > 0 && end < data.length) {
            if (end + 4 > data.length) return stop('is cut short: the event count needs 4 bytes.');
            n = v.getInt32(end, true);
            if (n < 0 || end + 4 + n * TD_EVENT_SIZE > data.length) return stop(`says it has ${n.toLocaleString('en-US')} events, more than the rest of the file holds.`);
            for (let i = 0; i < n; i++) {
                const e = end + 4 + i * TD_EVENT_SIZE;
                if (data[e] >= TD_EVENT_TYPES) return stop(`has an event of type ${data[e]}, which TD doesn't have.`);
                const frame = v.getUint32(e + 1, true) & 0x7ffffff;
                if (frame !== frames) return stop(`has an event for frame ${frame.toLocaleString('en-US')}.`);
            }
            eventsAt = end;
            end += 4 + n * TD_EVENT_SIZE;
        }
        visit?.({ index: frames, start: at, view, selected, eventsAt, events: n, end });
        frames++;
        events += n;
        at = end;
    }
    return { frames, events, end: at };
}

/** A TD recording: every frame fits, to the end of the file, and someone did something (no signature to go by). */
export function sniffTdRecording(data: Uint8Array): boolean {
    const walk = walkTdRecording(data);
    return !walk.problem && walk.events > 0;
}
