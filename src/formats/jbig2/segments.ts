/**
 * How a JBIG2 file is cut up (ITU T.88 sections 7.2 and D): a header, then segments, each with a header of its own
 * that says what it holds, which earlier segments it needs and which page it's for.
 */

export interface Segment {
    /** The bytes the offsets are into: a PDF keeps a picture's shared segments in a stream of their own. */
    source: Uint8Array;
    number: number;
    type: number;
    /** The byte the type is in, with two flags. */
    flags: number;
    /** The segments it needs, by number. */
    refs: number[];
    /** 0: no page of its own, for every page's use. */
    page: number;
    at: number;
    /** Where in the header the count of segments referred to starts, and how long it is; the numbers follow, `refSize` bytes each. */
    countAt: number;
    countLength: number;
    refSize: number;
    pageSize: number;
    headerLength: number;
    bodyAt: number;
    bodyLength: number;
    /** The header didn't say how long the data is: it was found by its end mark. */
    unmeasured: boolean;
    /** The file ends before the data does. */
    cut: boolean;
}

export const SIGNATURE = [0x97, 0x4a, 0x42, 0x32, 0x0d, 0x0a, 0x1a, 0x0a];

/** The most segments read from one file. */
const MOST_SEGMENTS = 100_000;

export interface Layout {
    /** How long the file header is: 0 for segments embedded in another format. */
    headerLength: number;
    sequential: boolean;
    /** The number of pages the header gives, or null when it says that isn't known. */
    pages: number | null;
    segments: Segment[];
    /** Where the last segment ends. */
    end: number;
    problems: string[];
}

const u32 = (d: Uint8Array, at: number) => ((d[at] << 24) | (d[at + 1] << 16) | (d[at + 2] << 8) | d[at + 3]) >>> 0;
const uint = (d: Uint8Array, at: number, size: number) => (size === 1 ? d[at] : size === 2 ? (d[at] << 8) | d[at + 1] : u32(d, at));
const n = (v: number) => v.toLocaleString('en-US');

/** A segment's header (section 7.2), or null when the bytes end first. */
function readHeader(source: Uint8Array, at: number): Segment | null {
    if (at + 11 > source.length) return null;
    const number = u32(source, at);
    const flags = source[at + 4];
    const countAt = at + 5;
    let count = source[countAt] >> 5;
    let countLength = 1;
    if (count === 7) {
        count = u32(source, countAt) & 0x1fffffff;
        countLength = 4 + Math.ceil((count + 1) / 8);
    } else if (count > 4) throw new Error(`Segment ${n(number)} at byte ${n(at)} says it refers to ${count} segments in the short form, which only goes to 4.`);
    const refSize = number <= 256 ? 1 : number <= 65536 ? 2 : 4;
    const pageSize = flags & 0x40 ? 4 : 1;
    let p = countAt + countLength;
    if (p + count * refSize + pageSize + 4 > source.length) return null;
    const refs: number[] = [];
    for (let i = 0; i < count; i++, p += refSize) refs.push(uint(source, p, refSize));
    const page = uint(source, p, pageSize);
    p += pageSize;
    const bodyLength = u32(source, p);
    p += 4;
    return { source, number, type: flags & 63, flags, refs, page, at, countAt, countLength, refSize, pageSize, headerLength: p - at, bodyAt: p, bodyLength, unmeasured: false, cut: false };
}

/** Where data of a length the header doesn't give ends (section 7.2.7): at an end mark, with the row count after it. */
function measure(source: Uint8Array, bodyAt: number): number | null {
    // Its 18th byte says how it's coded, and so which mark ends it.
    const [a, b] = source[bodyAt + 17] & 1 ? [0x00, 0x00] : [0xff, 0xac];
    for (let i = source.indexOf(a, bodyAt + 18); i >= 0 && i + 6 <= source.length; i = source.indexOf(a, i + 1)) if (source[i + 1] === b) return i + 6 - bodyAt;
    return null;
}

/** Settles where a segment's data is, from its header's length; returns where it ends. */
function place(s: Segment, at: number, problems: string[]): number {
    s.bodyAt = at;
    if (s.bodyLength === 0xffffffff) {
        s.unmeasured = true;
        const found = s.type === 38 ? measure(s.source, at) : null;
        if (found === null) {
            problems.push(
                s.type === 38
                    ? `Segment ${n(s.number)} gives no length for its data, and the mark that should end it isn’t there.`
                    : `Segment ${n(s.number)} gives no length for its data, which only an immediate generic region may do.`
            );
            s.cut = true;
            s.bodyLength = s.source.length - at;
        } else s.bodyLength = found;
    } else if (at + s.bodyLength > s.source.length) {
        problems.push(`Segment ${n(s.number)} says its data is ${n(s.bodyLength)} bytes, but only ${n(Math.max(0, s.source.length - at))} are left.`);
        s.cut = true;
        s.bodyLength = Math.max(0, s.source.length - at);
    }
    return at + s.bodyLength;
}

/** Segments one after another, each header with its data after it: a sequential file's, or those embedded in another format. */
export function readSegments(source: Uint8Array, start = 0): { segments: Segment[]; end: number; problems: string[] } {
    const segments: Segment[] = [];
    const problems: string[] = [];
    let at = start;
    while (at < source.length && segments.length < MOST_SEGMENTS) {
        let s: Segment | null;
        try {
            s = readHeader(source, at);
        } catch (e) {
            problems.push((e as Error).message);
            break;
        }
        if (!s) {
            // Fewer bytes than a header takes aren't one.
            if (source.length - at >= 11) problems.push(`The segment header at byte ${n(at)} runs past the end.`);
            break;
        }
        at = place(s, s.bodyAt, problems);
        segments.push(s);
        if (s.type === 51 || s.cut) break;
    }
    return { segments, end: at, problems };
}

/** A whole file: its header (section D.4), and its segments either way they can be laid out. */
export function readLayout(data: Uint8Array): Layout {
    if (!SIGNATURE.every((b, i) => data[i] === b)) throw new Error('No JBIG2 signature (97 “JB2” and CR LF, Ctrl-Z, LF).');
    if (data.length < 9) throw new Error('The file ends in its header.');
    const flags = data[8];
    const sequential = (flags & 1) === 1;
    const unknown = (flags & 2) !== 0;
    const headerLength = unknown ? 9 : 13;
    if (data.length < headerLength) throw new Error('The file ends in its header.');
    const pages = unknown ? null : u32(data, 9);
    if (sequential) return { headerLength, sequential, pages, ...readSegments(data, headerLength) };

    // Random access: every header first, up to the end of file segment's, then every segment's data in the same order.
    const segments: Segment[] = [];
    const problems: string[] = [];
    let at = headerLength;
    let ended = false;
    while (!ended && segments.length < MOST_SEGMENTS) {
        const s = readHeader(data, at);
        if (!s) break;
        at += s.headerLength;
        segments.push(s);
        ended = s.type === 51;
    }
    if (!ended) problems.push('There’s no end of file segment, which a random-access file must have: without it, nothing says where the headers end and the data starts.');
    for (const s of segments) at = place(s, Math.min(at, data.length), problems);
    return { headerLength, sequential, pages, segments, end: at, problems };
}

/** What a PDF keeps of a picture (T.88 section D.3: no file header, and no end of page or end of file) as a file of its own, with the segments it shares first. */
export function standalone(shared: Uint8Array | null, own: Uint8Array): Uint8Array {
    const last = Math.max(0, ...[shared, own].map((part) => (part ? readSegments(part).segments.reduce((m, s) => Math.max(m, s.number), 0) : 0)));
    const ending = (number: number, type: number, page: number) => [number >>> 24, (number >> 16) & 255, (number >> 8) & 255, number & 255, type, 0, page, 0, 0, 0, 0];
    // Sequential, and one page.
    const parts = [new Uint8Array([...SIGNATURE, 1, 0, 0, 0, 1]), shared ?? new Uint8Array(0), own, new Uint8Array([...ending(last + 1, 49, 1), ...ending(last + 2, 51, 0)])];
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}
