import { bytesLabel, field } from '../../core/bytes';
import { Budget, cutAt, FieldReader, glimpse, h, n, notBrokenDown, plural, quoted, textOf } from '../../core/field-reader';
import type { Entry, Field, FormatParser, Parsed } from '../../core/types';
import { decoder } from '../cfb/properties';
import { CHARSETS } from '../charsets';
import { bitmapFile, decodeBitmap, Drawing, shownSize, type Picture } from './drawing';
import { css, Gdi, solid, type Brush, type GdiObject, type Pen, type Region } from './gdi';
import { BACKGROUND, BRUSHES, COLOR_USE, FILL_MODE, FLOOD, HATCHES, LAYOUT, MAP_MODE, PEN_LINES, ROP2_NAMES, ropText, STRETCH } from './names';
import { boxText, brushStyle, capOf, dibText, dibTop, fontParts, fontText, hatch, joinOf, penStyle, pointList, restOf, textAlign } from './parts';
import { explain } from './notes';
import { PLACEABLE, sniffWmf } from './sniff';
import { isSymbolFont, symbolText } from './symbols';

/**
 * Windows metafiles (.wmf), Windows 3.0 on: a picture kept as the drawing calls that make it, one record each, which
 * Windows' GDI plays back. Clip art, Word's and PowerPoint's pictures, Windows Help and OLE's pictures of embedded objects
 * use them. Numbers are 16 bits, and sizes count 16-bit words. A placeable one (Aldus's addition, which nearly every
 * file has) starts with 22 bytes that say how big to show it: a plain one can only be stretched to whatever it's put in.
 *
 * Follows [MS-WMF] (v20240423, https://learn.microsoft.com/openspecs/windows_protocols/ms-wmf), whose names are the terms
 * here. Escapes are messages meant for a printer's driver; one of them, SETABORTPROC, had Windows run code from the
 * file itself (CVE-2005-4560, the "WMF exploit" of December 2005), so a file with one is called suspicious.
 *
 * Many real files break the spec in small ways that every program shrugs off, accepted quietly here: a last record cut
 * off by the header's size, a largest-record size or object count that's not the real one, a function's high byte that isn't
 * its size, options left over in unused fields.
 */

/** What one record's reader is given, and what it gives back. */
interface Context {
    r: FieldReader;
    /** Where the record ends. */
    end: number;
    /** The function's high byte says how many words of numbers it has; when that's all there is, a bitmap record has no bitmap. */
    bare: boolean;
    gdi: Gdi;
    file: File;
    /** What it does to the picture, once it's known to be whole. */
    play(what: () => void): void;
}
interface File {
    problems: string[];
    alerts: string[];
    entries: Entry[];
    /** The pieces of an EMF kept in escapes, and how many bytes it has in all. */
    emf: { parts: Uint8Array[]; size: number; at: number } | null;
    texts: string[];
}
interface Kind {
    name: string;
    term: string;
    note: string;
    /** Notes its parts and says what it does, in a few words. */
    read?(c: Context): string | void;
}

const x = (r: FieldReader, name = 'X', term = 'X', note?: string) => r.i16(name, term, { note });

/** Two numbers, y before x as WMF has them. */
function yx(r: FieldReader, terms: [string, string], names: [string, string] = ['Y', 'X'], note?: string): [number, number] {
    const y = r.i16(names[0], terms[0], { note });
    return [x(r, names[1], terms[1], note), y];
}
/** A box, stored bottom, right, top, left. */
function box(r: FieldReader, suffix = 'Rect'): [number, number, number, number] {
    const b = r.i16('Bottom', `Bottom${suffix}`);
    const right = r.i16('Right', `Right${suffix}`);
    const t = r.i16('Top', `Top${suffix}`);
    return [r.i16('Left', `Left${suffix}`), t, right, b];
}
const sizeText = (w: number, hgt: number) => `${n(w)} × ${n(hgt)}`;
const place = (px: number, py: number) => `${n(px)}, ${n(py)}`;

/** The arc records: a box whose ellipse it's part of, and two points whose directions from its middle say which part. */
function arc(kind: 'arc' | 'chord' | 'pie', name: string, term: string, note: string): Kind {
    const terms = kind === 'arc' ? ['YEndArc', 'XEndArc', 'YStartArc', 'XStartArc'] : ['YRadial2', 'XRadial2', 'YRadial1', 'XRadial1'];
    return {
        name,
        term,
        note,
        read({ r, gdi, play }) {
            const about = 'A point in the direction, from the ellipse’s middle, where the arc ends.';
            const from = 'A point in the direction where it starts, going counterclockwise.';
            const [ex, ey] = yx(r, [terms[0], terms[1]], ['End Y', 'End X'], about);
            const [sx, sy] = yx(r, [terms[2], terms[3]], ['Start Y', 'Start X'], from);
            const b = box(r);
            play(() => gdi.arc(b, [sx, sy], [ex, ey], kind));
            return `In ${boxText(b)}`;
        },
    };
}

/** A record with one number that sets something. */
function setting(name: string, term: string, note: string, part: string, partTerm: string, words: Record<number, string>, set: (g: Gdi, v: number) => void): Kind {
    return {
        name,
        term,
        note,
        read({ r, end, gdi, play }) {
            const v = r.pick(part, partTerm, 2, words);
            if (end - r.at === 2) r.u16('Reserved', 'Reserved', { note: 'Unused.', hex: true });
            play(() => set(gdi, v));
            return words[v] ?? `Unknown (${v})`;
        },
    };
}

const rop = (r: FieldReader) => r.u32('Operation', 'RasterOperation', { note: 'How it’s mixed with what’s there already.', show: ropText, hex: true });

/** Reads a DIB that takes the rest of the record: its fields, and how to draw it. */
function dib({ r, end, gdi, file }: Context, usage: number, name = 'Bitmap', term = 'DIB'): () => Picture | null {
    const at = r.at;
    if (end - at < 12) return () => null;
    let bits = at;
    r.group(name, term, () => {
        bits = dibTop(r, end, usage);
        if (end > r.at) r.bytes('Pixels', 'aData', end - r.at, 'Row by row, the bottom row first unless its height is negative.');
        return dibText(r, at);
    });
    return () => {
        const p = decodeBitmap(r.data.subarray(0, end), at, bits, end - bits, usage, gdi.s.palette);
        if (usage !== 1) keepBitmap(file, bitmapFile(r.data, at, bits - at, bits, end - bits), at);
        if ('problem' in p) {
            gdi.out.miss(`a bitmap (${p.problem})`);
            return null;
        }
        return p;
    };
}

/** Bitmaps offered as files, at most. */
const MOST_BITMAPS = 500;
export function keepBitmap(file: { entries: Entry[] }, data: Uint8Array, offset: number): void {
    const i = file.entries.filter((e) => e.label.startsWith('Bitmap ')).length + 1;
    if (i <= MOST_BITMAPS) file.entries.push({ name: null, label: `Bitmap ${i}.bmp`, offset, size: data.length, data });
}

/** A device-dependent bitmap (Bitmap16): its header, then its rows, padded to 16 bits, the top one first. */
function bitmap16({ r, end, gdi }: Context, name: string, term: string, bitsAt?: number): () => Picture | null {
    const at = r.at;
    let width = 0;
    let height = 0;
    let stride = 0;
    let depth = 0;
    r.group(name, term, () => {
        r.i16('Type', 'Type', { note: 'Always 0.' });
        width = r.i16('Width', 'Width', { show: (v) => plural(v, 'pixel') });
        height = r.i16('Height', 'Height', { show: (v) => plural(v, 'pixel') });
        stride = r.i16('Bytes per row', 'WidthBytes');
        r.u8('Planes', 'Planes', { note: 'Always 1.' });
        depth = r.u8('Bits per pixel', 'BitsPixel', { note: 'With more than 1, its colors are those of the screen it was made on, which nothing here says.' });
        if (bitsAt === undefined && end > r.at) r.bytes('Pixels', 'Bits', Math.min(end - r.at, Math.max(0, stride * height)), 'Row by row, the top row first.');
        return `${sizeText(width, height)}, ${plural(depth, 'bit')} per pixel`;
    });
    return () => {
        const from = bitsAt ?? at + 10;
        const known = depth === 1 || depth === 24 || depth === 32;
        if (!known || width <= 0 || height <= 0 || stride * 8 < width * depth || from + stride * height > end) {
            gdi.out.miss('a bitmap in a screen’s own colors');
            return null;
        }
        const rgba = new Uint8Array(width * height * 4).fill(255);
        const dark = parse6(gdi.s.textColor);
        const light = parse6(gdi.s.backColor);
        for (let y = 0; y < height; y++)
            for (let px = 0; px < width; px++) {
                const row = from + y * stride;
                const o = (y * width + px) * 4;
                if (depth === 1) rgba.set((r.data[row + (px >> 3)] >> (7 - (px & 7))) & 1 ? light : dark, o);
                else {
                    const p = row + (px * depth) / 8;
                    rgba.set([r.data[p + 2], r.data[p + 1], r.data[p]], o);
                }
            }
        return { width, height, rgba };
    };
}
const parse6 = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

/** The bitmap records without stretching (BITBLT, DIBBITBLT) and with it (STRETCHBLT, DIBSTRETCHBLT): an operation, where from, how big, where to. */
function blt(name: string, term: string, note: string, device: boolean, stretch: boolean): Kind {
    return {
        name,
        term,
        note,
        read(c) {
            const { r, gdi, play } = c;
            const operation = rop(r);
            let sw = 0;
            let sh = 0;
            if (stretch) {
                sh = r.i16('Source height', 'SrcHeight');
                sw = r.i16('Source width', 'SrcWidth');
            }
            const [sx, sy] = yx(r, ['YSrc', 'XSrc'], ['Source Y', 'Source X']);
            if (c.bare) r.u16('Reserved', 'Reserved', { note: 'Unused: with no bitmap, its place is taken by this.' });
            const hgt = r.i16('Height', stretch ? 'DestHeight' : 'Height');
            const w = r.i16('Width', stretch ? 'DestWidth' : 'Width');
            const [dx, dy] = yx(r, ['YDest', 'XDest'], ['Y', 'X']);
            if (c.bare) {
                play(() => gdi.patternBlt(dx, dy, w, hgt, operation));
                return `${ropText(operation)}, at ${place(dx, dy)}, ${sizeText(w, hgt)}`;
            }
            const draw = device ? bitmap16(c, 'Bitmap', 'Target') : dib(c, 0, 'Bitmap', 'Target');
            play(() => {
                const p = draw();
                if (p) gdi.picture(p, [sx, sy, stretch ? sw : Math.abs(w), stretch ? sh : Math.abs(hgt)], [dx, dy, w, hgt], operation);
            });
            return `At ${place(dx, dy)}, ${sizeText(w, hgt)}`;
        },
    };
}

/** Where a source rectangle counted from the bottom is from the top, for a DIB drawn by its own coordinates. */
export const fromTop = (p: Picture, sx: number, sy: number, w: number, hgt: number, topDown: boolean): [number, number, number, number] => [sx, topDown ? sy : p.height - sy - hgt, w, hgt];

/** A palette's colors: 4 bytes each, red, green and blue, then flags. */
function palette(r: FieldReader, end: number, start = 'Version'): { colors: [number, number, number][]; from: number } {
    const from = r.u16(start, 'Start', { note: start === 'Version' ? 'Always 0x0300 when a palette is made.' : 'The first entry these replace.', hex: start === 'Version' });
    const said = r.u16('Colors', 'NumberOfEntries');
    const count = Math.min(said, Math.max(0, Math.floor((end - r.at) / 4)));
    const colors = Array.from({ length: count }, (_, i) => [0, 1, 2].map((k) => r.u8At(r.at + i * 4 + k)) as [number, number, number]);
    if (count) paletteColors(r, colors, 'aPaletteEntries');
    return { colors, from };
}
/** A field for a palette's entries, each color one inside it. */
export function paletteColors(r: FieldReader, colors: [number, number, number][], term: string): void {
    if (!r.quiet)
        r.push({
            ...field('Entries', r.at, colors.length * 4, plural(colors.length, 'color'), 'Each is red, green and blue, then flags for how Windows treats it.', term),
            children: colors
                .slice(0, 1024)
                .map((c, i) => field(`Color ${i}`, r.at + i * 4, 4, css(...c), undefined, 'PaletteEntry', Array.from(r.data.subarray(r.at + i * 4, r.at + i * 4 + 4)).join(' '))),
        });
    if (!r.quiet && colors.length > 1024)
        r.fields[r.fields.length - 1].children!.push(field('More colors', r.at + 4096, (colors.length - 1024) * 4, n(colors.length - 1024), 'Not listed one by one.'));
    r.at += colors.length * 4;
}

/** Text's bytes in a font's character set, and which character each byte belongs to (Japanese, Chinese and Korean ones can take two). */
export function decodeText(bytes: Uint8Array, charset: number, face: string): { text: string; owner: number[] } {
    const page = CHARSETS[charset] ?? 1252;
    const symbols = charset === 2 || isSymbolFont(face);
    const owner: number[] = [];
    let text = '';
    if (symbols) for (const b of bytes) text += symbolText(String.fromCharCode(b), face);
    if (symbols || ![932, 936, 949, 950].includes(page)) return { text: symbols ? text : decoder(page).decode(bytes), owner: Array.from(bytes, (_, i) => i) };
    const d = decoder(page);
    for (let i = 0; i < bytes.length;) {
        const two = bytes[i] >= 0x81 && !(page === 932 && bytes[i] >= 0xa0 && bytes[i] < 0xe0) && i + 1 < bytes.length;
        const c = d.decode(bytes.subarray(i, i + (two ? 2 : 1)));
        owner.push(...Array(two ? 2 : 1).fill(text.length));
        text += c;
        i += two ? 2 : 1;
    }
    return { text, owner };
}

/** Draws a record's text: decoded for its font when it's played, since the font is what says how. */
function playText(c: Context, bytes: Uint8Array, px: number, py: number, dx: number[] | null, options: number, rect: [number, number, number, number] | null): void {
    const { gdi } = c;
    const { text, owner } = decodeText(bytes, gdi.s.font.charset, gdi.s.font.face);
    let advances: number[] | null = null;
    if (dx) {
        advances = Array.from({ length: text.length }, () => 0);
        dx.forEach((v, i) => (advances![owner[i]] = (advances![owner[i]] ?? 0) + v));
    }
    gdi.text(text, px, py, advances, options, rect);
}

const OPTIONS: [number, number, string, string, string?][] = [
    [1, 1, 'Fill behind it', 'ETO_OPAQUE', 'The rectangle is filled with the background color first.'],
    [2, 1, 'Cut to the rectangle', 'ETO_CLIPPED'],
    [4, 1, 'Glyphs, not characters', 'ETO_GLYPH_INDEX', 'The text is the numbers of the font’s glyphs, which only that font can say the letters of.'],
    [7, 1, 'Right to left', 'ETO_RTLREADING'],
    [10, 1, 'Local digits', 'ETO_NUMERICSLOCAL'],
    [11, 1, 'Latin digits', 'ETO_NUMERICSLATIN'],
    [13, 1, 'Both ways', 'ETO_PDY', 'Its spacing is pairs: how far across, then how far down.'],
];

/** The escapes with a use here, by their number: a name and what they're for. */
export const ESCAPES: Record<number, [string, string, string?]> = {
    1: ['Next page', 'NEWFRAME'],
    2: ['Stop printing', 'ABORTDOC'],
    3: ['Next band', 'NEXTBAND'],
    4: ['Set a color table entry', 'SETCOLORTABLE'],
    5: ['Get a color table entry', 'GETCOLORTABLE'],
    6: ['Send what’s waiting', 'FLUSHOUT'],
    7: ['Draft mode', 'DRAFTMODE'],
    8: ['Ask whether an escape is known', 'QUERYESCSUPPORT'],
    9: ['Set code to run', 'SETABORTPROC', 'Names a function to call to stop printing. In a file, it was how Windows could be made to run the bytes after it as a program (CVE-2005-4560).'],
    10: ['Start printing', 'STARTDOC'],
    11: ['End printing', 'ENDDOC'],
    12: ['Ask the page’s size', 'GETPHYSPAGESIZE'],
    13: ['Ask where the page starts', 'GETPRINTINGOFFSET'],
    14: ['Ask the scale', 'GETSCALINGFACTOR'],
    15: ['Comment', 'MFCOMMENT', 'Something for whoever made the file, or for a program that knows it. Windows ignores it.'],
    16: ['Set the pen’s width', 'SETPENWIDTH'],
    17: ['Copies', 'SETCOPYCOUNT'],
    18: ['Paper source', 'SETPAPERSOURCE'],
    19: ['Data for the printer', 'PASSTHROUGH', 'Sent to the printer as it is.'],
    20: ['Ask the kind of printer', 'GETTECHNOLOGY'],
    21: ['Line ends', 'SETLINECAP'],
    22: ['Line corners', 'SETLINEJOIN'],
    23: ['Corners’ limit', 'SETMITERLIMIT'],
    24: ['Band information', 'BANDINFO'],
    25: ['Draw a pattern', 'DRAWPATTERNRECT'],
    33: ['Print PostScript', 'EPSPRINTING'],
    37: ['PostScript', 'POSTSCRIPT_DATA', 'PostScript for the printer.'],
    38: ['Ignore PostScript', 'POSTSCRIPT_IGNORE'],
    42: ['Ask the device’s units', 'GETDEVICEUNITS'],
    0x0801: ['Ask about metafiles', 'METAFILE_DRIVER'],
    0x0c01: ['Ask about bitmaps', 'QUERYDIBSUPPORT'],
    0x1000: ['Start a path', 'BEGIN_PATH'],
    0x1001: ['Cut to the path', 'CLIP_TO_PATH'],
    0x1002: ['End the path', 'END_PATH'],
    0x100e: ['Open a channel', 'OPENCHANNEL'],
    0x100f: ['Download a header', 'DOWNLOADHEADER'],
    0x1010: ['Close the channel', 'CLOSECHANNEL'],
    0x1013: ['PostScript', 'POSTSCRIPT_PASSTHROUGH', 'PostScript for the printer.'],
    0x1014: ['Encapsulated PostScript', 'ENCAPSULATED_POSTSCRIPT', 'A whole EPS picture for a PostScript printer, in place of the records that draw it on a screen.'],
    0x1015: ['PostScript, how it’s used', 'POSTSCRIPT_IDENTIFY'],
    0x1016: ['PostScript to add', 'POSTSCRIPT_INJECTION'],
    0x1017: ['Ask about a JPEG', 'CHECKJPEGFORMAT'],
    0x1018: ['Ask about a PNG', 'CHECKPNGFORMAT'],
    0x1019: ['Ask about PostScript', 'GET_PS_FEATURESETTING'],
    0x101a: ['XPS', 'MXDC_ESCAPE'],
    0x11d8: ['Data for the printer', 'SPCLPASSTHROUGH2'],
};

/** An escape's number, size and data: a piece of an EMF, text for a printer, or bytes. */
function escape(c: Context): string {
    const { r, end, file, play } = c;
    const from = r.at;
    const code = r.u16('Escape', 'EscapeFunction', { note: 'What it asks the printer’s driver.', show: (v) => ESCAPES[v]?.[0] ?? `Unknown (${h(v, 4)})`, hex: true });
    const [name, , about] = ESCAPES[code] ?? [`Unknown (${h(code, 4)})`];
    const size = r.u16('Data', 'ByteCount', { note: 'How many bytes of data follow.', show: bytesLabel });
    const to = Math.min(end, r.at + size);
    if (code === 9) {
        play(() => {
            if (file.alerts.length) return;
            const code = end - from > 4 ? `, and ${bytesLabel(end - from - 4)} of data that Windows would have run` : '';
            file.alerts.push(
                `It has a SETABORTPROC escape${code}. Nothing makes one by accident: before a fix in January 2006, it let a picture run a program just by being looked at (CVE-2005-4560).`
            );
        });
    }
    if (code === 15 && to - r.at >= 34 && r.u32At(r.at) === 0x43464d57) {
        r.u32('Comment kind', 'CommentIdentifier', {
            hex: true,
            show: () => '“WMFC”: a piece of an EMF',
            note: 'Says the comment is one Windows makes, holding the same picture as an enhanced metafile.',
        });
        r.u32('Comment type', 'CommentType', { note: 'Always 1.' });
        r.u32('Version', 'Version', { hex: true, note: 'Which version of the arrangement, 0x00010000.' });
        r.u16('Checksum', 'Checksum', { hex: true, note: 'Makes all of the EMF’s 16-bit words add up to 0.' });
        r.u32('Flags', 'Flags', { note: 'Always 0.', hex: true });
        const pieces = r.u32('Pieces', 'CommentRecordCount', { note: 'How many comments the EMF is split into.' });
        const here = r.u32('In this piece', 'CurrentRecordSize', { show: bytesLabel });
        const left = r.u32('Still to come', 'RemainingBytes', { show: bytesLabel, note: 'What’s in the pieces after this one.' });
        const all = r.u32('EMF’s size', 'EnhancedMetafileDataSize', { show: bytesLabel });
        const data = r.data.subarray(r.at, Math.min(to, r.at + here));
        const at = r.at;
        r.bytes('Piece of the EMF', 'EnhancedMetafileData', data.length, 'Put together, the pieces are the same picture as an enhanced metafile, for programs that can use it. It’s under Contents.');
        play(() => {
            if (!file.emf || file.emf.size !== all) file.emf = { parts: [], size: all, at };
            file.emf.parts.push(data);
        });
        return `A piece of an EMF, ${bytesLabel(data.length)} of ${bytesLabel(all)}${pieces > 1 ? `, ${bytesLabel(left)} to come` : ''}`;
    }
    if (code === 0x1014 && to - r.at > 32) {
        r.u32('Size', undefined, { show: bytesLabel });
        r.u32('Version', 'Version');
        r.bytes('Corners', 'Points', 24, 'Where it goes: three corners, in fixed-point numbers of the picture’s units.');
        const data = r.data.subarray(r.at, to);
        const at = r.at;
        r.bytes('EPS', 'Data', data.length);
        play(() => file.entries.push({ name: null, label: 'PostScript.eps', offset: at, size: data.length, data }));
        return `Encapsulated PostScript, ${bytesLabel(data.length)}`;
    }
    let says = '';
    if (to > r.at) {
        const data = r.data.subarray(r.at, to);
        const text = textOf(data.subarray(0, 400)).replace(/\0+$/, '');
        // Tabs and line breaks, and printable characters: text, for the printer or whoever reads the file.
        const readable = text.length > 3 && /^[\t\n\r\x20-\x7e\xa0-\xff]+$/.test(text);
        if (readable) says = quoted(glimpse(text));
        r.push(field('Data', r.at, to - r.at, readable ? quoted(glimpse(text, 300)) : bytesLabel(to - r.at), about, 'EscapeData'));
        r.at = to;
    }
    return says ? `${name}: ${says}` : name;
}

const moveBy = (name: string, term: string, note: string, by: (g: Gdi, dx: number, dy: number) => void): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        const [dx, dy] = yx(r, ['YOffset', 'XOffset'], ['Down', 'Across']);
        play(() => by(gdi, dx, dy));
        return `By ${place(dx, dy)}`;
    },
});
const scaleBy = (name: string, term: string, note: string, by: (g: Gdi, xn: number, xd: number, yn: number, yd: number) => void): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        const yd = r.i16('Down, divided by', 'yDenom');
        const yn = r.i16('Down, times', 'yNum');
        const xd = r.i16('Across, divided by', 'xDenom');
        const xn = r.i16('Across, times', 'xNum');
        play(() => by(gdi, xn, xd, yn, yd));
        return `${n(xn)}/${n(xd)} across, ${n(yn)}/${n(yd)} down`;
    },
});
const pair = (name: string, term: string, note: string, size: boolean, set: (g: Gdi, px: number, py: number) => void): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        const [px, py] = yx(r, ['Y', 'X'], size ? ['Height', 'Width'] : ['Y', 'X']);
        play(() => set(gdi, px, py));
        return size ? sizeText(px, py) : place(px, py);
    },
});
const shape = (name: string, term: string, note: string, draw: (g: Gdi, b: [number, number, number, number]) => void, suffix = 'Rect'): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        const b = box(r, suffix);
        play(() => draw(gdi, b));
        return boxText(b);
    },
});
const objectNumber = (r: FieldReader, name: string, term: string) =>
    r.u16(name, term, { note: 'Objects are numbered from 0 as they’re made, each taking the lowest number that’s free.', show: (v) => `Object ${n(v)}` });
const describe = (o: GdiObject | undefined): string => {
    if (!o) return '';
    if (o.kind === 'font') return `: font ${fontText(o)}`;
    if (o.kind === 'pen') return `: a pen${o.paint.kind === 'color' ? `, ${o.paint.color}` : ''}`;
    if (o.kind === 'brush')
        return `: ${o.tile ? 'a patterned brush' : o.paint?.kind === 'color' ? `a brush, ${o.paint.color}` : o.paint?.kind === 'hatch' ? `a hatched brush, ${o.paint.color}` : 'a hollow brush'}`;
    return `: a ${o.kind === 'other' ? 'color space' : o.kind}`;
};
export { describe as describeObject };

/** A record that makes an object, which takes the lowest free number. */
const maker = (name: string, term: string, note: string, read: (c: Context) => { says: string; make: () => GdiObject }): Kind => ({
    name,
    term,
    note,
    read(c) {
        const { says, make } = read(c);
        const objects = c.gdi.objects;
        let i = 0;
        while (objects.has(i)) i++;
        c.play(() => objects.set(i, make()));
        return `Object ${n(i)}: ${says}`;
    },
});
const regionRecord = (name: string, term: string, note: string, use: (g: Gdi, region: Region, brush: Brush | undefined, frame: [number, number]) => void, brush = false, frame = false): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        const i = objectNumber(r, 'Region', 'Region');
        const b = brush ? objectNumber(r, 'Brush', 'Brush') : -1;
        const hgt = frame ? r.i16('Edge’s height', 'Height') : 0;
        const w = frame ? r.i16('Edge’s width', 'Width') : 0;
        play(() => {
            const region = gdi.objects.get(i);
            const with_ = gdi.objects.get(b);
            if (region?.kind === 'region') use(gdi, region, with_?.kind === 'brush' ? with_ : undefined, [w, hgt]);
        });
        return `Region ${n(i)}${brush ? `, brush ${n(b)}` : ''}`;
    },
});
const colorRecord = (name: string, term: string, note: string, set: (g: Gdi, color: string) => void): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        const ref = r.u32At(r.at);
        const color = r.color('Color', 'ColorRef');
        play(() => set(gdi, gdi.color(ref)));
        return color;
    },
});

/** Every record of [MS-WMF] 2.1.1.1, by its function. */
const RECORDS: Record<number, Kind> = {
    0x0000: { name: 'End', term: 'META_EOF', note: 'The last record.' },
    0x0035: { name: 'Use the palette', term: 'META_REALIZEPALETTE', note: 'Puts the selected palette’s colors into the display’s, on a screen with 256 colors.' },
    0x0037: {
        name: 'Change palette colors',
        term: 'META_SETPALENTRIES',
        note: 'Replaces colors of the selected palette.',
        read({ r, end, gdi, play }) {
            const p = palette(r, end, 'First entry');
            play(() => p.colors.forEach((c, i) => gdi.s.palette && (gdi.s.palette[p.from + i] = c)));
            return plural(p.colors.length, 'color');
        },
    },
    0x0102: setting('Background', 'META_SETBKMODE', 'Whether the gaps in text, dashed lines and hatches are filled.', 'Mode', 'BkMode', BACKGROUND, (g, v) => (g.s.opaque = v === 2)),
    0x0103: setting('Units', 'META_SETMAPMODE', 'What the picture’s numbers measure.', 'Mode', 'MapMode', MAP_MODE, (g, v) => (g.s.mode = v)),
    0x0104: setting('Mixing', 'META_SETROP2', 'How pens and brushes are mixed with what’s there already.', 'Mode', 'DrawMode', ROP2_NAMES, (g, v) => (g.s.rop2 = v)),
    0x0105: { name: 'Relative coordinates', term: 'META_SETRELABS', note: 'Reserved: Windows never did anything with it.', read: ({ r, end }) => restOf(r, end, 'Unused', 'Nothing reads it.') },
    0x0106: setting(
        'Filling',
        'META_SETPOLYFILLMODE',
        'Which parts of a shape whose lines cross are filled.',
        'Mode',
        'PolyFillMode',
        FILL_MODE,
        (g, v) => (g.s.fillRule = v === 2 ? 'nonzero' : 'evenodd')
    ),
    0x0107: setting('Shrinking bitmaps', 'META_SETSTRETCHBLTMODE', 'What happens to a bitmap’s rows and columns when it’s drawn smaller.', 'Mode', 'StretchMode', STRETCH, () => {}),
    0x0108: {
        name: 'Letter spacing',
        term: 'META_SETTEXTCHAREXTRA',
        note: 'Space added after each character of text.',
        read({ r, gdi, play }) {
            const v = r.i16('Extra', 'CharExtra', { note: 'In the picture’s units.' });
            play(() => (gdi.s.extra = v));
            return n(v);
        },
    },
    0x0127: {
        name: 'Go back to saved settings',
        term: 'META_RESTOREDC',
        note: 'Puts back the pen, brush, colors, units and the rest as they were saved.',
        read({ r, gdi, play }) {
            const v = r.i16('Which', 'nSavedDC', { note: 'Negative counts back from the last saved: -1 is the last. Positive is one by its number.' });
            play(() => gdi.restore(v));
            return v === -1 ? 'The last saved' : n(v);
        },
    },
    0x0139: {
        name: 'Resize the palette',
        term: 'META_RESIZEPALETTE',
        note: 'Gives the selected palette another number of colors.',
        read: ({ r }) => plural(r.u16('Colors', 'NumberOfEntries'), 'color'),
    },
    0x0142: maker('Make a patterned brush', 'META_DIBCREATEPATTERNBRUSH', 'A brush that fills with a bitmap, repeated.', (c) => {
        const { r } = c;
        const style = r.pick('Kind', 'Style', 2, BRUSHES, 'Black and white patterns (3) are drawn in the text and background colors.');
        const usage = r.pick('Colors are', 'ColorUsage', 2, COLOR_USE);
        const says = c.end - r.at >= 12 ? dibText(r, r.at) : 'no bitmap';
        const depth = r.u16At(r.at + 14);
        // A plain pattern (BS_PATTERN) can hold the older kind of bitmap: a DIB's starts with its header's size.
        const draw = style === 3 && r.u32At(r.at) !== 40 ? bitmap16(c, 'Pattern', 'Target') : dib(c, usage, 'Pattern', 'Target');
        return { says: `a pattern, ${says}`, make: () => ({ kind: 'brush', paint: solid('#808080'), tile: draw() ?? undefined, mono: style === 3 && depth === 1 }) };
    }),
    0x0149: setting(
        'Reading order',
        'META_SETLAYOUT',
        'Mirrors the picture, for languages written right to left.',
        'Order',
        'Layout',
        LAYOUT,
        (g, v) => v & 1 && g.out.miss('a right-to-left layout, which mirrors it')
    ),
    0x0201: colorRecord('Background color', 'META_SETBKCOLOR', 'The color behind text, dashed lines and hatches.', (g, c) => (g.s.backColor = c)),
    0x0209: colorRecord('Text color', 'META_SETTEXTCOLOR', 'The color of text drawn after it.', (g, c) => (g.s.textColor = c)),
    0x020a: {
        name: 'Justify text',
        term: 'META_SETTEXTJUSTIFICATION',
        note: 'Spreads a line of text by widening its spaces.',
        read({ r }) {
            const count = r.u16('Spaces', 'BreakCount', { note: 'How many spaces the line has to share the extra room.' });
            const extra = r.u16('Extra', 'BreakExtra', { note: 'How much room to share out, in the picture’s units.' });
            return `${n(extra)} over ${plural(count, 'space')}`;
        },
    },
    0x020b: pair('Window’s corner', 'META_SETWINDOWORG', 'The point, in the picture’s units, that goes at the top left.', false, (g, px, py) => (g.s.window = [px, py])),
    0x020c: pair('Window’s size', 'META_SETWINDOWEXT', 'How big the picture is in its own units: they’re stretched to fit what it’s shown in.', true, (g, px, py) => g.setWindowSize(px, py)),
    0x020d: pair('Viewport’s corner', 'META_SETVIEWPORTORG', 'Where the window’s corner goes on the device.', false, (g, px, py) => (g.s.viewport = [px, py])),
    0x020e: pair('Viewport’s size', 'META_SETVIEWPORTEXT', 'How big the window is on the device.', true, (g, px, py) => {
        if (px && py) g.s.viewportSize = [px, py];
    }),
    0x020f: moveBy('Move the window', 'META_OFFSETWINDOWORG', 'Moves the point that goes at the top left.', (g, dx, dy) => (g.s.window = [g.s.window[0] + dx, g.s.window[1] + dy])),
    0x0211: moveBy('Move the viewport', 'META_OFFSETVIEWPORTORG', 'Moves where the window goes on the device.', (g, dx, dy) => (g.s.viewport = [g.s.viewport[0] + dx, g.s.viewport[1] + dy])),
    0x0410: scaleBy('Scale the window', 'META_SCALEWINDOWEXT', 'Makes the window’s size larger or smaller.', (g, ...v) => g.scaleWindow(...v)),
    0x0412: scaleBy('Scale the viewport', 'META_SCALEVIEWPORTEXT', 'Makes the viewport’s size larger or smaller.', (g, ...v) => g.scaleViewport(...v)),
    0x0213: pair('Line', 'META_LINETO', 'Draws a line from the current position to here, and moves there.', false, (g, px, py) => g.lineTo(px, py)),
    0x0214: pair('Move', 'META_MOVETO', 'Moves the current position, where the next line starts.', false, (g, px, py) => g.moveTo(px, py)),
    0x0220: moveBy('Move the clipping region', 'META_OFFSETCLIPRGN', 'Moves the part of the picture that can be drawn on.', (g, dx, dy) => g.offsetClip(dx, dy)),
    0x0228: regionRecord('Fill a region', 'META_FILLREGION', 'Fills a region with a brush.', (g, o, b) => g.region(o.rects, b, 'fill', g.matrix), true),
    0x0231: {
        name: 'Font matching',
        term: 'META_SETMAPPERFLAGS',
        note: 'Whether a font has to match the device’s proportions.',
        read: ({ r }) => (r.u32('Flags', 'MapperValues', { hex: true }) & 1 ? 'Must match' : 'Needn’t match'),
    },
    0x0234: {
        name: 'Select a palette',
        term: 'META_SELECTPALETTE',
        note: 'Uses a palette for what’s drawn after it.',
        read({ r, gdi, play }) {
            const i = objectNumber(r, 'Palette', 'Palette');
            const o = gdi.objects.get(i);
            play(() => gdi.select(o));
            return `Object ${n(i)}${describe(o)}`;
        },
    },
    0x0324: {
        name: 'Polygon',
        term: 'META_POLYGON',
        note: 'A closed shape through its points, filled with the brush and outlined with the pen.',
        read({ r, end, gdi, play }) {
            const count = r.u16('Number of points', 'NumberOfPoints');
            const p = pointList(r, count, 2, end);
            play(() => gdi.draw((path, m) => path.poly(m, p, true), true));
            return plural(count, 'point');
        },
    },
    0x0325: {
        name: 'Lines',
        term: 'META_POLYLINE',
        note: 'Lines from point to point, not filled.',
        read({ r, end, gdi, play }) {
            const count = r.u16('Number of points', 'NumberOfPoints');
            const p = pointList(r, count, 2, end);
            play(() => gdi.draw((path, m) => path.poly(m, p, false), false));
            return plural(count, 'point');
        },
    },
    0x0415: shape('Don’t draw here', 'META_EXCLUDECLIPRECT', 'Takes a rectangle out of the part that can be drawn on.', (g, b) => g.clipRect(...b, false), ''),
    0x0416: shape('Draw only here', 'META_INTERSECTCLIPRECT', 'Keeps drawing inside a rectangle, and what it was already kept in.', (g, b) => g.clipRect(...b, true), ''),
    0x0418: shape('Ellipse', 'META_ELLIPSE', 'An ellipse that fits a rectangle.', (g, b) => g.draw((p, m) => p.ellipse(m, ...b), true)),
    0x0419: {
        name: 'Flood fill',
        term: 'META_FLOODFILL',
        note: 'Fills outward from a point with the brush, up to a border of a color.',
        read({ r, gdi, play }) {
            r.color('Border’s color', 'ColorRef');
            const [px, py] = yx(r, ['YStart', 'XStart']);
            play(() => gdi.out.miss('a flood fill'));
            return `From ${place(px, py)}`;
        },
    },
    0x0429: regionRecord('Outline a region', 'META_FRAMEREGION', 'Draws a region’s edge with a brush.', (g, o, b, f) => g.region(o.rects, b, 'frame', g.matrix, f), true, true),
    0x0436: {
        name: 'Animate the palette',
        term: 'META_ANIMATEPALETTE',
        note: 'Changes colors of the selected palette, and at once what’s drawn with them.',
        read: ({ r, end }) => plural(palette(r, end, 'First entry').colors.length, 'color'),
    },
    0x0521: {
        name: 'Text',
        term: 'META_TEXTOUT',
        note: 'Text at a point, in the selected font and the text color.',
        read(c) {
            const { r, end, file, play, gdi } = c;
            const count = r.u16('Length', 'StringLength', { show: (v) => plural(v, 'byte') });
            const size = Math.min(count, Math.max(0, end - r.at));
            const bytes = r.data.subarray(r.at, r.at + size);
            const { text } = decodeText(bytes, gdi.s.font.charset, gdi.s.font.face);
            r.push(field('Text', r.at, size, quoted(text), 'In the font’s character set.', 'String'));
            r.at += size;
            if (count & 1) r.bytes('Padding', undefined, 1, 'Makes the text an even number of bytes.');
            const [px, py] = yx(r, ['YStart', 'XStart']);
            play(() => {
                file.texts.push(text);
                playText(c, bytes, px, py, null, 0, null);
            });
            return quoted(glimpse(text));
        },
    },
    0x0a32: {
        name: 'Text',
        term: 'META_EXTTEXTOUT',
        note: 'Text at a point, with how far apart its characters are, and a rectangle to fill or keep to.',
        read(c) {
            const { r, end, gdi, file, play } = c;
            const [px, py] = yx(r, ['Y', 'X']);
            const count = r.i16('Length', 'StringLength', { show: (v) => plural(v, 'byte') });
            const options = r.bits(
                'Options',
                'fwOpts',
                2,
                OPTIONS.map(([a, b, name, term, note]) => [a, b, name, term, note]),
                'What to do besides drawing the text.'
            );
            let rect: [number, number, number, number] | null = null;
            if (options & 6) {
                rect = [0, 2, 4, 6].map((o) => r.i16At(r.at + o)) as [number, number, number, number];
                const v = rect;
                r.group('Rectangle', 'Rectangle', () => {
                    for (const side of ['Left', 'Top', 'Right', 'Bottom']) r.i16(side, side);
                    return boxText(v);
                }, 'What to fill, or keep the text in.'); // prettier-ignore
            }
            if (count < 0) play(() => file.problems.push('A piece of text says its length is less than nothing: it isn’t drawn.'));
            const size = Math.min(Math.max(0, count), Math.max(0, end - r.at));
            const bytes = r.data.subarray(r.at, r.at + size);
            const { text } = decodeText(bytes, gdi.s.font.charset, gdi.s.font.face);
            if (size) r.push(field('Text', r.at, size, options & 16 ? bytesLabel(size) : quoted(text), 'In the font’s character set.', 'String'));
            r.at += size;
            if (count & 1 && r.at < end) r.bytes('Padding', undefined, 1, 'Makes the text an even number of bytes.');
            let dx: number[] | null = null;
            const each = options & 0x2000 ? 4 : 2;
            if (size && end - r.at >= size * each) {
                dx = Array.from({ length: size }, (_, i) => r.i16At(r.at + i * each));
                r.push(field('Spacing', r.at, size * each, glimpse(dx.join(', ')), 'How far each character’s start is from the last one’s, in the picture’s units.', 'Dx'));
                r.at += size * each;
            }
            play(() => {
                if (options & 16) {
                    if (size) gdi.out.miss('text given as a font’s glyph numbers');
                    playText(c, bytes.subarray(0, 0), px, py, null, options, rect);
                    return;
                }
                if (text) file.texts.push(text);
                playText(c, bytes, px, py, dx, options, rect);
            });
            return size ? quoted(glimpse(text)) : rect ? `No text: fills ${boxText(rect)}` : 'No text';
        },
    },
    0x0538: {
        name: 'Polygons',
        term: 'META_POLYPOLYGON',
        note: 'Several closed shapes drawn as one, so one can be a hole in another.',
        read({ r, end, gdi, play }) {
            const count = r.u16('Number of polygons', 'NumberOfPolygons');
            const most = Math.min(count, Math.max(0, (end - r.at) >> 1));
            const counts = Array.from({ length: most }, (_, i) => r.u16At(r.at + i * 2));
            if (most) r.push(field('Points in each', r.at, most * 2, glimpse(counts.join(', ')), 'How many points each polygon has.', 'aPointsPerPolygon'));
            r.at += most * 2;
            const p = pointList(
                r,
                counts.reduce((a, b) => a + b, 0),
                2,
                end
            );
            play(() =>
                gdi.draw((path, m) => {
                    let at = 0;
                    for (const c of counts) {
                        path.poly(m, p, true, at, Math.min(p.length, at + c * 2));
                        at += c * 2;
                    }
                }, true)
            );
            return `${plural(count, 'polygon')}, ${plural(p.length / 2, 'point')}`;
        },
    },
    0x0548: {
        name: 'Flood fill',
        term: 'META_EXTFLOODFILL',
        note: 'Fills outward from a point with the brush.',
        read({ r, gdi, play }) {
            r.pick('Fills', 'Mode', 2, FLOOD);
            r.color('Color', 'ColorRef');
            const [px, py] = yx(r, ['Y', 'X']);
            play(() => gdi.out.miss('a flood fill'));
            return `From ${place(px, py)}`;
        },
    },
    0x041b: shape('Rectangle', 'META_RECTANGLE', 'A rectangle, filled with the brush and outlined with the pen.', (g, b) => g.draw((p, m) => p.rect(m, ...b), true)),
    0x041f: {
        name: 'One pixel',
        term: 'META_SETPIXEL',
        note: 'Sets one pixel’s color.',
        read({ r, gdi, play }) {
            const ref = r.u32At(r.at);
            const color = r.color('Color', 'ColorRef');
            const [px, py] = yx(r, ['Y', 'X']);
            play(() => gdi.region([[px, py, px + 1, py + 1]], { kind: 'brush', paint: solid(gdi.color(ref)) }, 'fill', gdi.matrix));
            return `${place(px, py)}: ${color}`;
        },
    },
    0x061c: {
        name: 'Rounded rectangle',
        term: 'META_ROUNDRECT',
        note: 'A rectangle whose corners are parts of an ellipse.',
        read({ r, gdi, play }) {
            const hgt = r.i16('Corners’ height', 'Height', { note: 'Of the ellipse that rounds the corners.' });
            const w = r.i16('Corners’ width', 'Width', { note: 'Of the ellipse that rounds the corners.' });
            const b = box(r);
            play(() => gdi.roundRect(...b, w, hgt));
            return boxText(b);
        },
    },
    0x061d: {
        name: 'Fill a rectangle',
        term: 'META_PATBLT',
        note: 'Fills a rectangle with the brush, mixed with what’s there.',
        read({ r, gdi, play }) {
            const operation = rop(r);
            const hgt = r.i16('Height', 'Height');
            const w = r.i16('Width', 'Width');
            const [px, py] = yx(r, ['YLeft', 'XLeft']);
            play(() => gdi.patternBlt(px, py, w, hgt, operation));
            return `At ${place(px, py)}, ${sizeText(w, hgt)}`;
        },
    },
    0x001e: { name: 'Save settings', term: 'META_SAVEDC', note: 'Keeps the pen, brush, colors, units and the rest, to go back to.', read: ({ gdi, play }) => play(() => gdi.save()) },
    0x081a: arc('pie', 'Pie slice', 'META_PIE', 'Part of an ellipse, with lines to its middle.'),
    0x0817: arc('arc', 'Arc', 'META_ARC', 'Part of an ellipse’s outline, counterclockwise.'),
    0x0830: arc('chord', 'Chord', 'META_CHORD', 'Part of an ellipse, cut off by a straight line.'),
    0x0626: { name: 'Escape', term: 'META_ESCAPE', note: 'A message for a printer’s driver, or a comment.', read: escape },
    0x012a: regionRecord('Invert a region', 'META_INVERTREGION', 'Inverts the colors in a region.', (g, o) => g.region(o.rects, undefined, 'invert', g.matrix)),
    0x012b: regionRecord('Fill a region', 'META_PAINTREGION', 'Fills a region with the selected brush.', (g, o) => g.region(o.rects, undefined, 'fill', g.matrix)),
    0x012c: {
        name: 'Clip to a region',
        term: 'META_SELECTCLIPREGION',
        note: 'Keeps drawing inside a region.',
        read({ r, gdi, play }) {
            const i = r.u16('Region', 'Region', { note: 'The region’s number; 0 for none, when object 0 isn’t one.', show: (v) => `Object ${n(v)}` });
            const o = gdi.objects.get(i);
            play(() => (o?.kind === 'region' ? gdi.select(o) : gdi.noClip()));
            return o?.kind === 'region' ? `Object ${n(i)}` : 'None: the whole picture again';
        },
    },
    0x012d: {
        name: 'Select an object',
        term: 'META_SELECTOBJECT',
        note: 'Uses a pen, brush, font or region for what’s drawn after it.',
        read({ r, gdi, play, file }) {
            const i = objectNumber(r, 'Object', 'ObjectIndex');
            const o = gdi.objects.get(i);
            play(() => {
                if (!o) file.problems.push(`A record selects object ${n(i)}, which hasn’t been made: what’s drawn after it may look wrong.`);
                gdi.select(o);
            });
            return `Object ${n(i)}${describe(o)}`;
        },
    },
    0x012e: {
        name: 'Place text by',
        term: 'META_SETTEXTALIGN',
        note: 'Which part of a text its point is.',
        read({ r, end, gdi, play }) {
            const v = textAlign(r, 2);
            if (end - r.at === 2) r.u16('Reserved', 'Reserved', { note: 'Unused.', hex: true });
            play(() => (gdi.s.align = v));
            return r.quiet ? undefined : r.fields.find((f) => f.term === 'TextAlignmentMode')?.value;
        },
    },
    0x0922: blt('Bitmap', 'META_BITBLT', 'Draws a bitmap in a screen’s own form, at its own size.', true, false),
    0x0b23: blt('Bitmap, stretched', 'META_STRETCHBLT', 'Draws a bitmap in a screen’s own form, stretched to a size.', true, true),
    0x0940: blt('Bitmap', 'META_DIBBITBLT', 'Draws a bitmap at its own size.', false, false),
    0x0b41: blt('Bitmap, stretched', 'META_DIBSTRETCHBLT', 'Draws a bitmap, stretched to a size.', false, true),
    0x0d33: {
        name: 'Bitmap',
        term: 'META_SETDIBTODEV',
        note: 'Puts a bitmap’s rows straight on the device.',
        read(c) {
            const { r, gdi, play } = c;
            const usage = r.pick('Colors are', 'ColorUsage', 2, COLOR_USE);
            const rows = r.u16('Rows', 'ScanCount', { note: 'How many of the bitmap’s rows are here.' });
            r.u16('First row', 'StartScan');
            const [sx, sy] = yx(r, ['yDib', 'xDib'], ['Source Y', 'Source X']);
            const hgt = r.u16('Height', 'Height');
            const w = r.u16('Width', 'Width');
            const [dx, dy] = yx(r, ['yDest', 'xDest'], ['Y', 'X']);
            const topDown = r.i32At(r.at + 8) < 0;
            const draw = dib(c, usage);
            play(() => {
                const p = draw();
                if (p) gdi.picture(p, fromTop(p, sx, sy, w, hgt || rows, topDown), [dx, dy, w, hgt], 0xcc0020);
            });
            return `At ${place(dx, dy)}, ${sizeText(w, hgt)}`;
        },
    },
    0x0f43: {
        name: 'Bitmap, stretched',
        term: 'META_STRETCHDIB',
        note: 'Draws a bitmap, stretched to a size: how nearly every picture in a WMF is kept.',
        read(c) {
            const { r, gdi, play } = c;
            const operation = rop(r);
            const usage = r.pick('Colors are', 'ColorUsage', 2, COLOR_USE);
            const sh = r.i16('Source height', 'SrcHeight');
            const sw = r.i16('Source width', 'SrcWidth');
            const [sx, sy] = yx(r, ['YSrc', 'XSrc'], ['Source Y', 'Source X']);
            const hgt = r.i16('Height', 'DestHeight');
            const w = r.i16('Width', 'DestWidth');
            const [dx, dy] = yx(r, ['yDst', 'xDst'], ['Y', 'X']);
            const topDown = r.i32At(r.at + 8) < 0;
            const bitmap = c.end - r.at >= 12;
            const draw = dib(c, usage);
            play(() => {
                const p = draw();
                if (p) gdi.picture(p, fromTop(p, sx, sy, sw, sh, topDown), [dx, dy, w, hgt], operation);
                else if (!bitmap) gdi.patternBlt(dx, dy, w, hgt, operation);
            });
            return `At ${place(dx, dy)}, ${sizeText(w, hgt)}`;
        },
    },
    0x01f0: {
        name: 'Delete an object',
        term: 'META_DELETEOBJECT',
        note: 'Frees an object’s number for the next one made.',
        read({ r, gdi, play }) {
            const i = objectNumber(r, 'Object', 'ObjectIndex');
            const says = describe(gdi.objects.get(i));
            play(() => gdi.objects.delete(i));
            return `Object ${n(i)}${says}`;
        },
    },
    0x00f7: maker('Make a palette', 'META_CREATEPALETTE', 'A list of colors that others name by number.', ({ r, end }) => {
        const { colors } = palette(r, end);
        return { says: `a palette of ${plural(colors.length, 'color')}`, make: () => ({ kind: 'palette', colors }) };
    }),
    0x01f9: maker('Make a patterned brush', 'META_CREATEPATTERNBRUSH', 'A brush that fills with a bitmap, repeated. Windows makes DIBCREATEPATTERNBRUSH instead.', (c) => {
        const { r, end } = c;
        const at = r.at;
        const draw = bitmap16(c, 'Bitmap', 'Bitmap16', at + 32);
        r.bytes('Pixels’ address', 'Bits', 4, 'Unused: where they were in memory.');
        r.bytes('Reserved', 'Reserved', 18, 'Unused.');
        if (end > r.at) r.bytes('Pattern', 'Pattern', end - r.at, 'The pixels, row by row, the top row first.');
        return { says: 'a pattern', make: () => ({ kind: 'brush', paint: solid('#808080'), tile: draw() ?? undefined }) };
    }),
    0x02fa: maker('Make a pen', 'META_CREATEPENINDIRECT', 'What lines and outlines are drawn with.', ({ r, gdi }) => {
        const style = penStyle(r, 2);
        const width = r.i16('Width', 'Width', { note: 'In the picture’s units: 0 is as thin as the device can draw.' });
        r.i16('Width, unused', 'Width', { note: 'The y of the point the width is stored as. Nothing reads it.' });
        const ref = r.u32At(r.at);
        const color = r.color('Color', 'ColorRef');
        const says = (style & 15) === 5 ? 'a pen that draws nothing' : `a pen, ${color}, ${(PEN_LINES[style & 15] ?? 'unknown').toLowerCase()}, ${n(width)} wide`;
        return { says, make: (): Pen => ({ kind: 'pen', style, width: Math.abs(width), cosmetic: false, paint: solid(gdi.color(ref)), cap: capOf(style), join: joinOf(style) }) };
    }),
    0x02fb: maker('Make a font', 'META_CREATEFONTINDIRECT', 'What text is drawn with: a font by its name and size, or the nearest there is.', ({ r, end }) => {
        const font = fontParts(r, false, end);
        return { says: `font ${fontText(font)}`, make: () => font };
    }),
    0x02fc: maker('Make a brush', 'META_CREATEBRUSHINDIRECT', 'What shapes are filled with.', ({ r, gdi }) => {
        const style = brushStyle(r, 2);
        const ref = r.u32At(r.at);
        const color = r.color('Color', 'ColorRef');
        const kind = hatch(r, 2, style);
        const says = style === 1 ? 'a hollow brush' : style === 2 ? `a brush, ${color}, ${(HATCHES[kind] ?? 'hatched').toLowerCase()}` : `a brush, ${color}`;
        return {
            says,
            make: (): Brush => ({
                kind: 'brush',
                paint: style === 1 ? null : style === 2 && kind < 6 ? { kind: 'hatch', style: kind as 0, color: gdi.color(ref) } : solid(gdi.color(ref)),
            }),
        };
    }),
    0x06ff: maker('Make a region', 'META_CREATEREGION', 'An area made of rectangles, to fill or to clip to.', ({ r, end }) => {
        r.u16('Next in chain', 'nextInChain', { note: 'Unused.' });
        r.i16('Kind', 'ObjectType', { note: 'Always 6: a region.' });
        r.u32('Count', 'ObjectCount', { note: 'Unused.' });
        r.i16('Size', 'RegionSize', { show: bytesLabel });
        const scans = r.i16('Bands', 'ScanCount', { note: 'How many bands, from the top down, it’s made of.' });
        r.i16('Longest band', 'maxScan', { note: 'The most points any band has.' });
        r.group('Bounds', 'BoundingRectangle', () => {
            for (const side of ['Left', 'Top', 'Right', 'Bottom']) r.i16(side, side);
        });
        const rects: Region['rects'] = [];
        for (let i = 0; i < scans && end - r.at >= 8; i++) {
            r.group(`Band ${i + 1}`, 'Scan', () => {
                const count = r.u16('Points', 'Count', { note: 'Two for each stretch: its left and right.' });
                const top = r.u16('Top', 'Top');
                const bottom = r.u16('Bottom', 'Bottom');
                for (let k = 0; k + 1 < count && end - r.at >= 6; k += 2) rects.push([r.u16('Left', 'Left'), top, r.u16('Right', 'Right'), bottom]);
                r.u16('Points, again', 'Count2');
                return `${n(top)} to ${n(bottom)}`;
            });
        }
        return { says: `a region of ${plural(rects.length, 'rectangle')}`, make: () => ({ kind: 'region', rects }) };
    }),
};
/** A record by its function's low byte: the high one is only a size, which some programs get wrong. */
const BY_LOW = new Map(Object.entries(RECORDS).map(([k, v]) => [Number(k) & 0xff, v]));

const parser: FormatParser = {
    parse(data): Parsed {
        if (!sniffWmf(data)) throw new Error('This isn’t a Windows metafile: it doesn’t start with a WMF header (type 1 or 2, 9 words long, version 1.0 or 3.0) and a record that fits.');
        const warnings: string[] = [];
        const file: File = { problems: [], alerts: [], entries: [], emf: null, texts: [] };
        const top = new FieldReader(data, 0);
        const summary: [string, string][] = [];

        let frame: { box: [number, number, number, number]; inch: number } | null = null;
        if (top.u32At(0) === PLACEABLE) {
            let sum = 0;
            for (let i = 0; i < 20; i += 2) sum ^= top.u16At(i);
            top.group(
                'Placeable header',
                'META_PLACEABLE',
                () => {
                    top.u32('Key', 'Key', { hex: true, note: 'What marks a placeable metafile: always 0x9AC6CDD7.' });
                    top.u16('Handle', 'HWmf', { note: 'The metafile’s number in memory: 0 in a file.' });
                    const b = [0, 2, 4, 6].map((o) => top.i16At(top.at + o)) as [number, number, number, number];
                    top.group(
                        'Frame',
                        'BoundingBox',
                        () => {
                            for (const side of ['Left', 'Top', 'Right', 'Bottom']) top.i16(side, side);
                            return boxText(b);
                        },
                        'The rectangle the picture fills, in its own units.'
                    );
                    const inch = top.u16('Units per inch', 'Inch', { note: 'How many of its units make an inch: 1440 and 96 are usual.' });
                    top.u32('Reserved', 'Reserved', { note: 'Always 0.' });
                    const said = top.u16('Checksum', 'Checksum', { hex: true, note: 'The ten words before it, XORed together.' });
                    if (said !== sum)
                        warnings.push(`The placeable header’s checksum is ${h(said, 4)}, but its words make ${h(sum, 4)}: it was changed, or written wrong. Some programs won’t open it.`);
                    frame = { box: b, inch };
                    return boxText(b);
                },
                'Says how big to show the picture. Aldus added it for PageMaker, and nearly every program writes it.'
            );
        }
        const start = top.at;
        let words = 0;
        let objects = 0;
        let version = 0;
        top.group(
            'Header',
            'META_HEADER',
            () => {
                top.pick('Kind', 'Type', 2, { 1: 'In memory', 2: 'On disk' }, 'Where the metafile was kept. Files say either.');
                top.u16('Header size', 'HeaderSize', { note: 'In 16-bit words: always 9.', show: (v) => plural(v, 'word') });
                version = top.pick('Version', 'Version', 2, { 0x100: '1.0 (no bitmaps but a screen’s own)', 0x300: '3.0' }, 'Windows 3.0 added bitmaps that work on any screen.');
                top.u16('Size, low part', 'SizeLow', { note: 'The metafile’s size in words, without the placeable header: its low 16 bits.', hex: true });
                top.u16('Size, high part', 'SizeHigh', { note: 'The size’s high 16 bits.', hex: true });
                words = top.u32At(start + 6);
                objects = top.u16('Objects', 'NumberOfObjects', { note: 'How many pens, brushes, fonts and the like exist at once, at most.' });
                top.u32('Largest record', 'MaxRecord', {
                    note: 'The largest record’s size, for a program to know how much memory to set aside.',
                    show: (v) => `${plural(v, 'word')} (${bytesLabel(v * 2)})`,
                });
                top.u16('Members', 'NumberOfMembers', { note: 'Unused.' });
                return plural(words, 'word');
            },
            'How big the metafile is and what playing it takes.'
        );

        const drawing = new Drawing();
        const gdi = new Gdi(drawing, [96 / 25.4, 96 / 25.4], true);
        const budget = new Budget();
        const fields = [...top.fields];
        explain(fields);
        const counts = new Map<string, number>();
        let at = top.at;
        let ended = false;
        let records = 0;
        let unknown = 0;
        let short = 0;
        let unlisted: Field | null = null;
        while (at + 6 <= data.length) {
            const size = top.u32At(at) * 2;
            const code = top.u16At(at + 4);
            if (size < 6 || at + size > data.length) {
                // The last record of many files says 0 words, or one too many: what matters is that it's the end.
                if (code === 0 && size <= 8) {
                    fields.push(field('End', at, Math.min(6, data.length - at), undefined, 'The last record.', 'META_EOF'));
                    at = Math.min(data.length, at + 6);
                    ended = true;
                } else
                    warnings.push(
                        size < 6
                            ? `Record ${n(records + 1)} says it’s ${bytesLabel(size)}, less than its own size and function take: what’s after it can’t be read.`
                            : `Record ${n(records + 1)} says it’s ${bytesLabel(size)}, but only ${bytesLabel(data.length - at)} are left: the file is cut short, or damaged.`
                    );
                break;
            }
            records++;
            const end = at + size;
            const kind = RECORDS[code] ?? BY_LOW.get(code & 0xff);
            const r = new FieldReader(data, at, 0, !budget.open);
            const plays: (() => void)[] = [];
            r.u32('Size', 'RecordSize', { note: 'In 16-bit words, these four bytes and all.', show: (v) => `${plural(v, 'word')} (${bytesLabel(v * 2)})` });
            r.u16('Function', 'RecordFunction', { hex: true, show: () => kind?.name ?? 'Unknown', note: 'What it does. The high byte is how many words of numbers it has, for most.' });
            if (code !== 0x0213 && code !== 0x0214) gdi.settle();
            let says: string | void = undefined;
            if (kind?.read) says = kind.read({ r, end, bare: size / 2 === (code >> 8) + 3, gdi, file, play: (f) => void plays.push(f) });
            else if (!kind) {
                unknown++;
                says = `Function ${h(code, 4)}`;
            }
            if (r.at > end) short++;
            else for (const f of plays) f();
            restOf(r, end);
            counts.set(kind?.term ?? 'unknown', (counts.get(kind?.term ?? 'unknown') ?? 0) + 1);
            if (r.quiet) {
                if (!unlisted) fields.push((unlisted = notBrokenDown(at, 0, '')));
                unlisted.length = end - unlisted.offset;
                unlisted.value = bytesLabel(unlisted.length);
            } else {
                const f: Field = {
                    ...field(kind?.name ?? 'Unknown record', at, size, says ?? undefined, kind?.note ?? 'A function [MS-WMF] doesn’t list.', kind?.term ?? undefined, h(code, 4)),
                    children: r.at > end ? cutAt(end, r.fields) : r.fields,
                };
                explain([f]);
                budget.take(f);
                fields.push(f);
            }
            at = end;
            if (code === 0) {
                ended = true;
                break;
            }
        }
        if (!ended) warnings.push('It has no end record: it may be cut short.');
        if (short) warnings.push(`${plural(short, 'record is', 'records are')} too short for what ${short === 1 ? 'it has' : 'they have'} to say, and ${short === 1 ? 'isn’t' : 'aren’t'} drawn.`);
        if (unknown) warnings.push(`${plural(unknown, 'record has', 'records have')} a function no version of Windows defines.`);
        const said = start + words * 2;
        // Word's and others' sizes are often a word or two off, or leave out the placeable header's.
        if (words && ended && Math.abs(said - at) > 44) warnings.push(`The header says the metafile is ${bytesLabel(words * 2)}, but its records take ${bytesLabel(at - start)}.`);
        for (const p of new Set(file.problems)) warnings.push(p);

        if (file.emf) {
            const total = file.emf.parts.reduce((a, p) => a + p.length, 0);
            const whole = new Uint8Array(total);
            let to = 0;
            for (const p of file.emf.parts) {
                whole.set(p, to);
                to += p.length;
            }
            file.entries.unshift({ name: null, label: 'Enhanced metafile.emf', offset: file.emf.at, size: total, data: whole });
            if (total !== file.emf.size) warnings.push(`The EMF kept in its comments should be ${bytesLabel(file.emf.size)}, but its pieces come to ${bytesLabel(total)}.`);
        }

        // What to show: the placeable header's frame or the window, where they were when drawing started; or all that's drawn.
        const { view, width, height, how } = viewOf(gdi, drawing, frame);
        const box = frame as { box: [number, number, number, number]; inch: number } | null;
        if (box?.inch) summary.push(['Size', `${inches(Math.abs(box.box[2] - box.box[0]) / box.inch)} × ${inches(Math.abs(box.box[3] - box.box[1]) / box.inch)} in`]);
        else summary.push(['Size', how]);
        summary.push(['Version', version === 0x100 ? '1.0' : '3.0'], ['Records', `${n(records)}, drawing ${plural(drawing.items.length, 'thing')}`], ['Objects', `${n(objects)} at once`]);
        if (file.emf) summary.push(['Also holds', 'the same picture as an EMF, in its comments']);
        const text = file.texts.join('\n');
        const shown = drawing.preview(view, width, height);
        return {
            title: `Windows metafile (WMF)${box ? ', placeable' : ''}`,
            summary,
            fields,
            entries: file.entries.length ? file.entries : undefined,
            preview:
                shown && text.trim()
                    ? {
                          kind: 'stack',
                          items: [
                              { title: 'Picture', preview: shown },
                              { title: 'Its text', preview: { kind: 'text', text, maxLines: 20 } },
                          ],
                      }
                    : (shown ?? undefined),
            end: at,
            warnings,
            alerts: file.alerts.length ? file.alerts : undefined,
        };
    },
};

const inches = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** The part of a drawing to show, and its size in pixels. */
function viewOf(
    gdi: Gdi,
    drawing: Drawing,
    frame: { box: [number, number, number, number]; inch: number } | null
): { view: [number, number, number, number]; width: number; height: number; how: string } {
    const m = gdi.first ?? gdi.matrix;
    const mapped = (l: number, t: number, r: number, b: number): [number, number, number, number] => {
        const xs = [m[0] * l + m[4], m[0] * r + m[4]];
        const ys = [m[3] * t + m[5], m[3] * b + m[5]];
        return [Math.min(...xs), Math.min(...ys), Math.abs(xs[1] - xs[0]), Math.abs(ys[1] - ys[0])];
    };
    const [l, t, r, b] = drawing.box;
    const drawn: [number, number, number, number] | null = r > l && b > t ? [l, t, r - l, b - t] : null;
    /** Whether any of what's drawn is in a view. */
    const shows = (v: [number, number, number, number]) => v[2] > 0 && v[3] > 0 && (!drawn || (drawn[0] < v[0] + v[2] && drawn[1] < v[1] + v[3] && l + drawn[2] > v[0] && t + drawn[3] > v[1]));
    const shaped = frame && shownSize((Math.abs(frame.box[2] - frame.box[0]) / (frame.inch || 96)) * 96, (Math.abs(frame.box[3] - frame.box[1]) / (frame.inch || 96)) * 96);
    // The window is what's stretched to the size the picture is shown at, whatever units the frame is in. It can be changed
    // as it goes: its first is the picture's, as playing it would have it.
    if (gdi.windowed && gdi.firstWindow) {
        const { at, size } = gdi.firstWindow;
        const view = mapped(at[0], at[1], at[0] + size[0], at[1] + size[1]);
        const [width, height] = shaped ?? [fit(view).width, fit(view).height];
        if (shows(view)) return { view, width, height, how: `${n(Math.abs(size[0]))} × ${n(Math.abs(size[1]))} of its own units: it doesn’t say how big they are` };
    }
    if (frame && shaped) {
        const view = mapped(...frame.box);
        if (shows(view)) return { view, width: shaped[0], height: shaped[1], how: '' };
    }
    const view = drawn ?? [0, 0, 1, 1];
    return { view, ...fit(view), how: 'not said' };
}

/** A size to show a picture at when it doesn't say: its shape, 600 pixels on its longer side. */
function fit(view: [number, number, number, number]): { width: number; height: number } {
    const by = 600 / Math.max(view[2], view[3]);
    return { width: Math.max(1, Math.round(view[2] * by)), height: Math.max(1, Math.round(view[3] * by)) };
}

export default parser;
