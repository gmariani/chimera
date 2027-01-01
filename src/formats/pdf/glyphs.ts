import { readCff, type Cff } from '../font/cff';
import { trueTypeGlyph } from '../font/glyf';
import { glyphText, standardName } from '../font/glyph-names';
import { MAC_GLYPH_NAMES } from '../font/names';
import type { PathCommand } from '../font/raster';
import { Fields } from '../font/table';
import { readType1 } from '../font/type1';
import type { Resolver } from './file';
import { textFont, type TextFont } from './fonts';
import { Dict, Stream } from './syntax';

/**
 * The shapes a font's codes are drawn with (ISO 32000-1 sections 9.6 to 9.9). A PDF usually carries its fonts, often
 * only the glyphs it uses: Type 1 (/FontFile), TrueType (/FontFile2), or CFF and OpenType (/FontFile3). Which glyph a
 * code is goes by name in Type 1 and CFF, by the font's own character map in TrueType (9.6.6.4 has the order they're
 * tried in), and by number (CID) in composite fonts. A Type 3 font's glyphs are content streams of their own. A font
 * the file doesn't carry is drawn with one the computer has that's like it, placed by the widths the file gives.
 */
export interface DrawFont {
    text: TextFont;
    /** A code's outline, in text space units before the size; null when only a font of the computer's can draw it. */
    outline(code: number, cid: number): PathCommand[] | null;
    type3?: { matrix: number[]; resources: Dict | null; glyph(code: number): Stream | null };
    /** What to draw it with when the file doesn't carry it, or it can't be read. */
    substitute: { face: string; family: 'serif' | 'sans-serif' | 'monospace'; weight: number; italic: boolean };
    /** Said when it isn't drawn with its own glyphs. */
    missing?: string;
    /** Its name, when the file doesn't carry it: another is drawn in its place. */
    absent?: string;
    /** Glyphs hang from the middle of their top, line under line (writing mode 1). */
    vertical?: { across: (cid: number) => { x: number; y: number; advance: number } };
}

const STREAM_LIMIT = 1 << 27;
const cache = new WeakMap<Dict, DrawFont>();

type Glyphs = (code: number, cid: number) => PathCommand[] | null;

/** A path moved into text space. */
const scaled = (path: PathCommand[], m: number[]): PathCommand[] =>
    path.map((c) => {
        if (c[0] === 'Z') return c;
        const out: (string | number)[] = [c[0]];
        for (let i = 1; i < c.length; i += 2) {
            const [x, y] = [c[i] as number, c[i + 1] as number];
            out.push(x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]);
        }
        return out as unknown as PathCommand;
    });

/** The tables of a TrueType or OpenType file this needs, each where it is. */
function tablesOf(data: Uint8Array): Map<string, { at: number; length: number }> {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const out = new Map<string, { at: number; length: number }>();
    let start = 0;
    // A collection: the first font in it.
    if (data.length > 16 && view.getUint32(0) === 0x74746366) start = view.getUint32(12);
    if (start + 12 > data.length) return out;
    const count = view.getUint16(start + 4);
    for (let i = 0; i < count && start + 28 + i * 16 <= data.length; i++) {
        const p = start + 12 + i * 16;
        const at = view.getUint32(p + 8);
        const tag = String.fromCharCode(...data.subarray(p, p + 4));
        if (at < data.length) out.set(tag, { at, length: Math.min(view.getUint32(p + 12), data.length - at) });
    }
    return out;
}

/** A character map of a TrueType font: which glyph each of its codes is (formats 0, 4, 6, 10 and 12). */
function readCmaps(data: Uint8Array, at: number): Map<string, (code: number) => number> {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const out = new Map<string, (code: number) => number>();
    const u16 = (p: number) => (p + 2 <= data.length ? view.getUint16(p) : 0);
    const u32 = (p: number) => (p + 4 <= data.length ? view.getUint32(p) : 0);
    const count = u16(at + 2);
    for (let i = 0; i < Math.min(count, 64); i++) {
        const p = at + 4 + i * 8;
        const key = `${u16(p)} ${u16(p + 2)}`;
        const t = at + u32(p + 4);
        const format = u16(t);
        if (format === 0) out.set(key, (c) => (c < 256 ? (data[t + 6 + c] ?? 0) : 0));
        else if (format === 6) {
            const first = u16(t + 6);
            const size = u16(t + 8);
            out.set(key, (c) => (c >= first && c < first + size ? u16(t + 10 + (c - first) * 2) : 0));
        } else if (format === 4) {
            const segments = u16(t + 6) >> 1;
            const [ends, starts] = [t + 14, t + 16 + segments * 2];
            const [deltas, offsets] = [starts + segments * 2, starts + segments * 4];
            out.set(key, (c) => {
                if (c > 0xffff) return 0;
                for (let s = 0; s < segments; s++) {
                    if (c > u16(ends + s * 2)) continue;
                    const from = u16(starts + s * 2);
                    if (c < from) return 0;
                    const delta = u16(deltas + s * 2);
                    const offset = u16(offsets + s * 2);
                    if (!offset) return (c + delta) & 0xffff;
                    const g = u16(offsets + s * 2 + offset + (c - from) * 2);
                    return g ? (g + delta) & 0xffff : 0;
                }
                return 0;
            });
        } else if (format === 12) {
            const groups = Math.min(u32(t + 12), Math.floor(data.length / 12));
            out.set(key, (c) => {
                let [lo, hi] = [0, groups - 1];
                while (lo <= hi) {
                    const m = (lo + hi) >> 1;
                    const g = t + 16 + m * 12;
                    if (c < u32(g)) hi = m - 1;
                    else if (c > u32(g + 4)) lo = m + 1;
                    else return u32(g + 8) + c - u32(g);
                }
                return 0;
            });
        }
    }
    return out;
}

/** The post table's glyph names (format 2, or 1's standard ones), each with its glyph. */
function postNames(data: Uint8Array, table: { at: number; length: number } | undefined): Map<string, number> {
    const out = new Map<string, number>();
    if (!table || table.length < 32) return out;
    const view = new DataView(data.buffer, data.byteOffset + table.at, table.length);
    const version = view.getUint32(0);
    if (version === 0x00010000) MAC_GLYPH_NAMES.forEach((name, g) => out.set(name, g));
    if (version !== 0x00020000 || table.length < 34) return out;
    const count = Math.min(view.getUint16(32), (table.length - 34) >> 1);
    const own: string[] = [];
    for (let p = 34 + count * 2; p < table.length;) {
        const size = view.getUint8(p);
        own.push(String.fromCharCode(...data.subarray(table.at + p + 1, Math.min(table.at + p + 1 + size, table.at + table.length))));
        p += 1 + size;
    }
    for (let g = 0; g < count; g++) {
        const i = view.getUint16(34 + g * 2);
        const name = i < 258 ? MAC_GLYPH_NAMES[i] : own[i - 258];
        if (name && !out.has(name)) out.set(name, g);
    }
    return out;
}

/** Mac OS Roman's code for each character, for the (1, 0) character map. */
const macCodes = (() => {
    const out = new Map<string, number>();
    try {
        const mac = new TextDecoder('macintosh');
        for (let c = 0x20; c < 256; c++) out.set(mac.decode(Uint8Array.of(c)), c);
    } catch {
        for (let c = 0x20; c < 127; c++) out.set(String.fromCharCode(c), c);
    }
    return out;
})();

function trueType(data: Uint8Array, font: TextFont, composite: boolean, toGlyph: (cid: number) => number): Glyphs | null {
    const tables = tablesOf(data);
    const [head, loca, glyf, maxp] = ['head', 'loca', 'glyf', 'maxp'].map((t) => tables.get(t));
    if (!head || head.length < 54 || !loca || !glyf) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const size = view.getUint16(head.at + 18) || 1000;
    const long = view.getUint16(head.at + 50) === 1;
    const count = Math.min(maxp && maxp.length >= 6 ? view.getUint16(maxp.at + 4) + 1 : 65_536, loca.length >> (long ? 2 : 1));
    const places = Array.from({ length: count }, (_, i) => (long ? view.getUint32(loca.at + i * 4) : view.getUint16(loca.at + i * 2) * 2));
    const m = [1 / size, 0, 0, 1 / size, 0, 0];
    const draw = (g: number) => scaled(trueTypeGlyph(data, glyf.at, places, g), m);
    if (composite) return (_, cid) => draw(toGlyph(cid));
    const cmap = tables.get('cmap');
    const maps = cmap ? readCmaps(data, cmap.at) : new Map<string, (code: number) => number>();
    const named = postNames(data, tables.get('post'));
    const unicode = maps.get('3 10') ?? maps.get('3 1') ?? maps.get('0 3') ?? maps.get('0 4') ?? maps.get('0 1') ?? maps.get('0 0');
    const symbol = maps.get('3 0');
    const mac = maps.get('1 0');
    // By the code itself: the symbol map has it at 0xF000 and on (or 0xF100, 0xF200), the Macintosh one as it is.
    const direct = (code: number) => symbol?.(code) || symbol?.(0xf000 + code) || symbol?.(0xf100 + code) || symbol?.(0xf200 + code) || mac?.(code) || 0;
    const byName = (code: number) => {
        const name = font.names[code];
        if (!name) return 0;
        const character = glyphText(name);
        return (
            (character && unicode?.(character.codePointAt(0)!)) ||
            (character && mac?.(macCodes.get(character) ?? -1)) ||
            named.get(name) ||
            // A subset's glyphs can be named by their place: g12, glyph12, cid12.
            Number(/^(?:g|glyph|cid|index)0*(\d+)$/.exec(name)?.[1] ?? 0)
        );
    };
    return (code) => draw((font.encoded && !symbol ? byName(code) || direct(code) : direct(code) || byName(code)) || unicode?.(code) || (maps.size ? 0 : code));
}

/** The CFF font in the data: the data itself, or an OpenType file's CFF table. */
function cffOf(data: Uint8Array): Uint8Array | null {
    if (data[0] === 1 && data[1] <= 1) return data;
    const table = tablesOf(data).get('CFF ');
    return table ? data.subarray(table.at, table.at + table.length) : null;
}

/** A CFF font's own encoding (section 12): each code's glyph. */
function cffEncoding(data: Uint8Array, cff: Cff): (code: number) => number {
    const at = cff.top.find((e) => e.op === 'Encoding')?.operands[0] ?? 0;
    const byName = new Map(cff.glyphNames.map((name, g) => [name, g]));
    if (at <= 1 || at >= data.length) return (code) => byName.get(standardName(code) ?? '') ?? 0;
    const map = new Map<number, number>();
    const format = data[at] & 0x7f;
    const count = data[at + 1];
    if (format === 0) for (let i = 0; i < count; i++) map.set(data[at + 2 + i], i + 1);
    else if (format === 1)
        for (let i = 0, g = 1; i < count; i++) {
            const [first, left] = [data[at + 2 + i * 2], data[at + 3 + i * 2]];
            for (let k = 0; k <= left; k++) map.set(first + k, g++);
        }
    if (data[at] & 0x80) {
        const extra = at + 2 + (format === 0 ? count : count * 2);
        for (let i = 0; i < data[extra]; i++) {
            const name = cff.string((data[extra + 2 + i * 3] << 8) | data[extra + 3 + i * 3]);
            if (byName.has(name)) map.set(data[extra + 1 + i * 3], byName.get(name)!);
        }
    }
    return (code) => map.get(code) ?? 0;
}

function compact(file: Uint8Array, font: TextFont, composite: boolean, toGlyph: ((cid: number) => number) | null): Glyphs | null {
    const data = cffOf(file);
    if (!data) return null;
    const cff = readCff(data, 0, new Fields());
    if (!cff.glyphCount) return null;
    const own = cff.top.find((e) => e.op === 'FontMatrix')?.operands;
    const m = own?.length === 6 && own[0] ? own : [0.001, 0, 0, 0.001, 0, 0];
    const draw = (g: number) => scaled(cff.glyph(g), m);
    if (composite) {
        // In a CID-keyed font the charset says which glyph is which CID; in another, the CID is the glyph's number.
        if (toGlyph) return (_, cid) => draw(toGlyph(cid));
        if (!cff.top.some((e) => e.op === 'ROS')) return (_, cid) => draw(cid);
        const glyphs = new Map<number, number>();
        cff.glyphNames.forEach((name, g) => {
            const cid = Number(/\d+$/.exec(name)?.[0] ?? (g ? NaN : 0));
            if (!glyphs.has(cid)) glyphs.set(cid, g);
        });
        return (_, cid) => draw(glyphs.get(cid) ?? 0);
    }
    const byName = new Map<string, number>();
    const byText = new Map<string, number>();
    cff.glyphNames.forEach((name, g) => {
        if (!byName.has(name)) byName.set(name, g);
        const t = glyphText(name);
        if (t && !byText.has(t)) byText.set(t, g);
    });
    const builtIn = cffEncoding(data, cff);
    return (code) => {
        const name = font.names[code];
        const named = name ? (byName.get(name) ?? byText.get(glyphText(name) ?? '\0')) : undefined;
        return draw((font.encoded ? named : (font.differs(code) ? named : undefined) || builtIn(code) || named) ?? (builtIn(code) || 0));
    };
}

function postScript(data: Uint8Array, font: TextFont): Glyphs | null {
    const type1 = readType1(data, standardName);
    if (!type1) return null;
    const byText = new Map<string, string>();
    for (const name of type1.glyphs.keys()) {
        const t = glyphText(name);
        if (t && !byText.has(t)) byText.set(t, name);
    }
    const has = (name: string | null | undefined) => (name && type1.glyphs.has(name) ? name : undefined);
    return (code) => {
        const said = font.names[code];
        const named = has(said) ?? has(said ? byText.get(glyphText(said) ?? '\0') : undefined);
        const own = has(type1.encoding ? type1.encoding.get(code) : standardName(code));
        const name = font.encoded || font.differs(code) ? (named ?? own) : (own ?? named);
        return scaled(type1.glyph(name ?? '.notdef'), type1.matrix);
    };
}

/** The computer's fonts to stand in for one the file doesn't carry: by its name, and what its descriptor says of it. */
function substituteFor(base: string, flags: number, weight: number): DrawFont['substitute'] {
    const name = base.replace(/^[A-Z]{6}\+/, '');
    const plain = name.toLowerCase();
    const italic = /ital|obli/.test(plain) || (flags & 64) !== 0;
    const bold = /bold|black|heavy|demi/.test(plain) || (flags & (1 << 18)) !== 0;
    const mono = /cour|mono|consol|typewriter/.test(plain) || (flags & 1) !== 0;
    const serif = !mono && (/times|roman|serif|^symbol|georgia|garamond|book|palat|minion|cambria|century/.test(plain.replace('sansserif', '').replace('sans-serif', '')) || (flags & 2) !== 0);
    const face = /^(arial|helvetica)/.test(plain)
        ? 'Helvetica'
        : /^times/.test(plain)
          ? 'Times New Roman'
          : /^courier/.test(plain)
            ? 'Courier New'
            : /^symbol|dingbat/.test(plain)
              ? ''
              : name
                    .replace(/[-,](?=[^-,]*$).*(bold|ital|obli|roman|regular|medium|light|black|mt).*$/i, '')
                    .replace(/(PS)?MT$/, '')
                    // "TrebuchetMS" is a name joined up: Trebuchet MS.
                    .replace(/([a-z])([A-Z])/g, '$1 $2');
    return { face, family: mono ? 'monospace' : serif ? 'serif' : 'sans-serif', weight: bold ? 700 : weight >= 100 && weight <= 1000 ? weight : 400, italic };
}

/** A font as a page is drawn with it. */
export function drawFont(r: Resolver, font: Dict): DrawFont {
    const known = cache.get(font);
    if (known) return known;
    const text = textFont(r, font, STREAM_LIMIT);
    const subtype = font.name('Subtype') ?? '';
    const composite = subtype === 'Type0';
    const own = composite ? (r.dict(r.array(font.get('DescendantFonts'))[0]) ?? font) : font;
    const descriptor = r.dict(own.get('FontDescriptor'));
    const base = own.name('BaseFont') ?? font.name('BaseFont') ?? '';
    const made: DrawFont = { text, outline: () => null, substitute: substituteFor(base, r.number(descriptor?.get('Flags')) ?? 0, r.number(descriptor?.get('FontWeight')) ?? 400) };
    const called = base.replace(/^[A-Z]{6}\+/, '') || 'with no name';
    if (subtype === 'Type3') {
        const procs = r.dict(font.get('CharProcs'));
        const matrix = r.array(font.get('FontMatrix')).map((x) => r.number(x) ?? 0);
        made.type3 = {
            matrix: matrix.length === 6 ? matrix : [0.001, 0, 0, 0.001, 0, 0],
            resources: r.dict(font.get('Resources')),
            glyph: (code) => {
                const name = text.names[code];
                return name ? r.stream(procs?.get(name)) : null;
            },
        };
    } else {
        let find: Glyphs | null = null;
        const key = ['FontFile', 'FontFile2', 'FontFile3'].find((k) => r.stream(descriptor?.get(k)));
        const file = key ? r.stream(descriptor!.get(key)) : null;
        if (file) {
            const decoded = r.decode(file, STREAM_LIMIT);
            const data = decoded.data;
            const map = r.get(own.get('CIDToGIDMap'));
            const bytes = map instanceof Stream ? r.decode(map, 1 << 18).data : null;
            const toGlyph = bytes ? (cid: number) => ((bytes[cid * 2] ?? 0) << 8) | (bytes[cid * 2 + 1] ?? 0) : null;
            // Which kind it is goes by its bytes: writers mix up the three keys.
            const attempt = (f: () => Glyphs | null) => {
                try {
                    find ??= f();
                } catch {
                    // Not that kind, or too damaged to read: the next is tried.
                }
            };
            if (!decoded.sealed && data.length > 4) {
                const truetype = (data[0] === 0 && data[1] === 1) || /^(true|ttcf)/.test(String.fromCharCode(...data.subarray(0, 4)));
                if (truetype) attempt(() => trueType(data, text, composite, toGlyph ?? ((cid) => cid)));
                attempt(() => compact(data, text, composite, toGlyph));
                if (!composite) attempt(() => postScript(data, text));
                if (!truetype) attempt(() => trueType(data, text, composite, toGlyph ?? ((cid) => cid)));
            }
            if (!find) made.missing = `the font ${called} can’t be read, so its text is drawn with another`;
        } else made.absent = called;
        if (made.absent && composite && text.unmapped) {
            made.missing = `text in ${called} isn’t drawn, because the file has neither the font nor what its codes stand for`;
            made.absent = undefined;
        }
        if (find) {
            const drawn = new Map<number, PathCommand[]>();
            const glyphs: Glyphs = find;
            made.outline = (code, cid) => {
                const k = composite ? cid : code;
                let path = drawn.get(k);
                if (!path) {
                    try {
                        path = glyphs(code, cid) ?? [];
                    } catch {
                        // A damaged glyph is left out, as readers do.
                        path = [];
                    }
                    drawn.set(k, path);
                }
                return path;
            };
        }
    }
    if (text.vertical) made.vertical = { across: verticals(r, own, (cid) => text.widthOf(cid)) };
    cache.set(font, made);
    return made;
}

/** Section 9.7.4.3: how far a vertical glyph moves the pen down, and where its origin is from the horizontal one. */
function verticals(r: Resolver, font: Dict, widthOf: (cid: number) => number) {
    const [y = 880, w1 = -1000] = r.array(font.get('DW2')).map((x) => r.number(x) ?? 0);
    const own = new Map<number, [number, number, number]>();
    const list = r.array(font.get('W2'));
    for (let i = 0; i < Math.min(list.length, 200_000);) {
        const start = r.number(list[i]);
        const next = r.get(list[i + 1]);
        if (start === null) break;
        if (Array.isArray(next)) {
            for (let k = 0; k + 2 < next.length; k += 3) own.set(start + k / 3, [0, 1, 2].map((j) => r.number(next[k + j]) ?? 0) as [number, number, number]);
            i += 2;
        } else {
            const end = Math.min(r.number(next) ?? 0, start + 65_535);
            const v = [2, 3, 4].map((j) => r.number(list[i + j]) ?? 0) as [number, number, number];
            for (let c = start; c <= end && own.size < 65_536; c++) own.set(c, v);
            i += 5;
        }
    }
    return (cid: number) => {
        const v = own.get(cid);
        return v ? { advance: v[0] / 1000, x: v[1] / 1000, y: v[2] / 1000 } : { advance: w1 / 1000, x: widthOf(cid) / 2, y: y / 1000 };
    };
}
