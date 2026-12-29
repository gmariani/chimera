/** Builds small Windows metafiles record by record, for the samples and the reader's tests. */

export const i16 = (...v: number[]) => v.flatMap((x) => [x & 0xff, (x >> 8) & 0xff]);
export const i32 = (...v: number[]) => v.flatMap((x) => [x & 0xff, (x >> 8) & 0xff, (x >> 16) & 0xff, (x >>> 24) & 0xff]);
export const f32 = (...v: number[]) => Array.from(new Uint8Array(Float32Array.from(v).buffer));
export const chars = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
export const wide = (s: string) => i16(...chars(s));
const padded = (b: number[], to: number) => [...b, ...Array.from({ length: (to - (b.length % to)) % to }, () => 0)];
const sized = (b: number[], size: number) => [...b, ...Array.from({ length: size - b.length }, () => 0)];

/** A WMF record: its size in words, its function, its data. */
export const wmfRecord = (code: number, data: number[] = []) => {
    const body = padded(data, 2);
    return [...i32(3 + body.length / 2), ...i16(code), ...body];
};
/** A WMF: a placeable header when there's a frame, the header, the records and an end. */
export function wmfFile(records: number[][], { frame, inch = 96, objects = 8 }: { frame?: [number, number, number, number]; inch?: number; objects?: number } = {}): Uint8Array {
    const all = [...records, wmfRecord(0)];
    const words = 9 + all.reduce((a, r) => a + r.length / 2, 0);
    const header = [...i16(1, 9, 0x300), ...i32(words), ...i16(objects), ...i32(Math.max(...all.map((r) => r.length / 2))), ...i16(0)];
    const start = frame ? [...i32(0x9ac6cdd7), ...i16(0, ...frame, inch), ...i32(0)] : [];
    let sum = 0;
    for (let i = 0; i < start.length; i += 2) sum ^= start[i] | (start[i + 1] << 8);
    return Uint8Array.from([...start, ...(frame ? i16(sum) : []), ...header, ...all.flat()]);
}
/** A LOGFONT with 8-bit characters. */
export const wmfFont = (height: number, face: string, { weight = 400, charset = 0, angle = 0 } = {}) =>
    wmfRecord(0x02fb, [...i16(height, 0, angle, angle, weight), 0, 0, 0, charset, 0, 0, 0, 0x22, ...chars(face), 0]);

/** An EMF record: its type, its size, its data. */
export const emfRecord = (type: number, data: number[] = []) => {
    const body = padded(data, 4);
    return [...i32(type, 8 + body.length), ...body];
};
/** An EMF on a screen of 960 × 768 pixels, 254 × 203.2 mm (96 pixels to the inch): its header says it's `size` pixels. */
export function emfFile(records: number[][], { size = [320, 200], objects = 8 }: { size?: [number, number]; objects?: number } = {}): Uint8Array {
    const all = [...records, emfRecord(14, i32(0, 16, 20))];
    const bytes = 108 + all.reduce((a, r) => a + r.length, 0);
    const header = [
        ...i32(0, 0, size[0] - 1, size[1] - 1, 0, 0, Math.round((size[0] * 2540) / 96), Math.round((size[1] * 2540) / 96)),
        ...chars(' EMF'),
        ...i32(0x10000, bytes, all.length + 1),
        ...i16(objects, 0),
        ...i32(0, 0, 0, 960, 768, 254, 203),
        ...i32(0, 0, 0),
        ...i32(254_000, 203_200),
    ];
    return Uint8Array.from([...emfRecord(1, header), ...all.flat()]);
}
/** EMR_EXTCREATEFONTINDIRECTW, with the 92 bytes of LOGFONTW alone. */
export const emfFont = (id: number, height: number, face: string, { weight = 400 } = {}) => emfRecord(82, [...i32(id, height, 0, 0, 0, weight), 0, 0, 0, 0, 0, 0, 0, 0x22, ...sized(wide(face), 64)]);
/** EMR_EXTTEXTOUTW at a point, each character `step` wide. */
export const emfText = (x: number, y: number, s: string, step: number) => {
    const text = padded(wide(s), 4);
    return emfRecord(84, [...i32(0, 0, -1, -1, 1), ...f32(1, 1), ...i32(x, y, s.length, 76, 0, 0, 0, -1, -1, 76 + text.length), ...text, ...i32(...Array.from(s, () => step))]);
};

/** An EMF+ record: its type, flags, size and data. */
export const plusRecord = (type: number, flags: number, data: number[] = []) => {
    const body = padded(data, 4);
    return [...i16(0x4000 + type, flags), ...i32(12 + body.length, body.length), ...body];
};
/** The comment EMF+ records are kept in. */
export const plusComment = (records: number[][]) => emfRecord(70, [...i32(4 + records.reduce((a, r) => a + r.length, 0)), ...chars('EMF+'), ...records.flat()]);
export const PLUS = 0xdbc01002;
export const plusHeader = (dual = false) => plusRecord(1, dual ? 1 : 0, i32(PLUS, 1, 96, 96));

/** An 8 × 8 24-bit DIB, bottom row first: a checkerboard of two colors, given red first. */
export function checkerDib(a: number[], b: number[]): number[] {
    const rows = Array.from({ length: 8 }, (_, y) => Array.from({ length: 8 }, (_x, x) => ((x >> 1) + (y >> 1)) & 1).flatMap((odd) => (odd ? b : a).toReversed()));
    return [...i32(40, 8, 8), ...i16(1, 24), ...i32(0, 192, 0, 0, 0, 0), ...rows.flat()];
}

const rgb = (color: number) => i32(((color >> 16) & 0xff) | (color & 0xff00) | ((color & 0xff) << 16));

/**
 * A placeable WMF: a house on a hill under a sun, in 1,440 units to the inch, with a line of text turned 90°, a hatched
 * roof and a checkered door that's a bitmap.
 */
export function wmfPicture(): Uint8Array {
    const brush = (color: number, style = 0, hatch = 0) => wmfRecord(0x02fc, [...i16(style), ...rgb(color), ...i16(hatch)]);
    const pen = (color: number, width: number, style = 0) => wmfRecord(0x02fa, [...i16(style, width, 0), ...rgb(color)]);
    const select = (i: number) => wmfRecord(0x012d, i16(i));
    return wmfFile(
        [
            wmfRecord(0x0103, i16(8)), // Its own units, stretched to fit.
            wmfRecord(0x020b, i16(0, 0)),
            wmfRecord(0x020c, i16(2880, 4320)),
            brush(0xcfe4f7), // 0
            pen(0x1b3a5c, 30), // 1
            brush(0xf2c230), // 2
            brush(0x5f9e4a), // 3
            brush(0xb5482e, 2, 3), // 4: hatched
            brush(0xf4ead5), // 5
            wmfFont(-240, 'Arial', { weight: 700, angle: 900 }), // 6
            pen(0, 0, 5), // 7: draws nothing
            select(7),
            select(0),
            wmfRecord(0x041b, i16(2880, 4320, 0, 0)), // The sky.
            select(1),
            select(2),
            wmfRecord(0x0418, i16(960, 3960, 240, 3240)), // The sun.
            select(3),
            wmfRecord(0x0830, i16(2880, -400, 2880, 4720, 3900, 4720, 2100, -400)), // The hill: the top of an ellipse.
            select(5),
            wmfRecord(0x041b, i16(2400, 2400, 1440, 1200)), // The walls.
            select(4),
            wmfRecord(0x0324, i16(3, 1080, 1440, 1800, 780, 2520, 1440)), // The roof.
            wmfRecord(0x0f43, [...i32(0x00cc0020), ...i16(0, 8, 8, 0, 0, 720, 360, 1680, 1620), ...checkerDib([0x7a, 0x4a, 0x26], [0xa8, 0x6e, 0x3f])]), // The door.
            select(6),
            wmfRecord(0x0102, i16(1)),
            wmfRecord(0x0209, rgb(0x1b3a5c)),
            wmfRecord(0x0a32, [...i16(2100, 420, 9, 0), ...chars('A picture')]),
            ...[0, 2, 3, 5].map((i) => wmfRecord(0x01f0, i16(i))),
        ],
        { frame: [0, 0, 4320, 2880], inch: 1440 }
    );
}

/** An EMF: a chart with a gradient behind it, curves in a path, a line of evenly spaced text, and a comment. */
export function emfPicture(): Uint8Array {
    const vertex = (x: number, y: number, c: number) => [...i32(x, y), ...i16((c >> 8) & 0xff00, c & 0xff00, (c & 0xff) << 8, 0)];
    const brush = (id: number, color: number) => emfRecord(39, [...i32(id, 0), ...rgb(color), ...i32(0)]);
    const pen = (id: number, color: number, width: number, style = 0) => emfRecord(38, [...i32(id, style, width, 0), ...rgb(color)]);
    const bars = [60, 95, 40, 120];
    return emfFile([
        emfRecord(118, [...i32(0, 0, 319, 199, 2, 1, 1), ...vertex(0, 0, 0x0c2a4d), ...vertex(320, 200, 0x2d6ea3), ...i32(0, 1)]),
        brush(1, 0xb7e33a),
        pen(2, 0xcfe4f7, 1),
        emfFont(3, -18, 'Arial', { weight: 700 }),
        pen(4, 0xffffff, 3),
        emfRecord(37, i32(1)),
        emfRecord(37, i32(2)),
        ...bars.map((h, i) => emfRecord(43, i32(40 + i * 65, 170 - h, 85 + i * 65, 170))),
        emfRecord(37, i32(4)),
        emfRecord(59), // A path: a curve through the bars' tops.
        emfRecord(27, i32(20, 150)),
        emfRecord(88, [...i32(0, 0, 0, 0, 6), ...i16(80, 40, 120, 160, 160, 90, 200, 20, 240, 60, 300, 30)]),
        emfRecord(60),
        emfRecord(64, i32(0, 0, 319, 199)),
        emfRecord(37, i32(3)),
        emfRecord(18, i32(1)),
        emfRecord(24, rgb(0xffffff)),
        emfText(20, 10, 'Bars and a curve', 11),
        emfRecord(70, [...i32(14), ...chars('Made for tests')]),
        ...[1, 2, 3, 4].map((id) => emfRecord(40, i32(id))),
    ]);
}

/** An EMF whose picture is EMF+ alone: see-through circles over a gradient, a string in a box, and the WMF inside it. */
export function emfPlusPicture(): Uint8Array {
    const inner = Array.from(wmfPicture());
    const object = (id: number, type: number, data: number[]) => plusRecord(8, (type << 8) | id, [...i32(PLUS), ...data]);
    const ellipse = (color: number, x: number, y: number, size: number) => plusRecord(0x0e, 0x8000, [...i32(color), ...f32(x, y, size, size)]);
    const face = 'Arial';
    const words = 'Two metafiles, one inside the other';
    return emfFile([
        plusComment([
            plusHeader(),
            plusRecord(0x1e, 9), // Smooth lines.
            object(0, 1, [...i32(4, 0, 0), ...f32(0, 0, 320, 200), ...i32(0xfff4ead5, 0xffb7d3ea, 0, 0)]),
            plusRecord(0x0a, 0, [...i32(0, 1), ...f32(0, 0, 320, 200)]),
            ellipse(0x80d1495b, 20, 30, 90),
            ellipse(0x80edae49, 70, 30, 90),
            ellipse(0x8000798c, 45, 75, 90),
            object(1, 5, [...i32(2, 2, inner.length - 22), ...inner.slice(0, 22), 0, 0, ...inner.slice(22)]),
            plusRecord(0x1a, 1, [...i32(0, 2), ...f32(0, 0, 4320, 2880), ...f32(180, 30, 126, 84)]),
            object(2, 6, [...f32(14), ...i32(2, 1, 0, face.length), ...wide(face)]),
            object(3, 7, [...i32(0, 0, 1, 1, 0, 0), ...f32(0, 0, 0, 1), ...i32(0, 0, 0, 0)]),
            plusRecord(0x1c, 0x8002, [...i32(0xff1b3a5c, 3, words.length), ...f32(170, 125, 146, 60), ...wide(words)]),
            plusRecord(2, 0),
        ]),
    ]);
}
