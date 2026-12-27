import { Bytes, bytesLabel, field, hex } from '../../core/bytes';
import { Budget, FieldReader, n, plural } from '../../core/field-reader';
import { placeField } from '../../core/placing';
import type { Field, FormatParser } from '../../core/types';
import { cut, identify, isFlacBlock, isPicture } from './codecs';
import type { Codec, PacketSaid } from './codecs';

/**
 * Ogg: a chain of pages, each a 27-byte header, a table of segment lengths and
 * the segments. Segments join into packets (a length under 255 ends one), which
 * can run across pages. Pages of several streams can be mixed, told apart by
 * serial number. A stream's first packets say what's in it: Vorbis, Opus or FLAC
 * sound, which the browser plays; Speex and Theora, which are only described.
 * What the packets hold is in codecs.ts, with its sources.
 *
 * The pages, and the names of their fields, are RFC 3533's
 * (https://www.rfc-editor.org/rfc/rfc3533).
 */

/** Pages shown one by one, at most. */
const MAX_PAGES = 3000;
/** Streams whose headers are read, at most: a file built to have a page of each could have millions. */
const MAX_STREAMS = 1000;
/** Streams whose tables are broken out: each can have thousands of fields. */
const MAX_DETAILED = 4;
/** Enough packets to reach every codec's identification, tags and setup. */
const HEADER_PACKETS = 3;
/** FLAC can have more: one for each metadata block. */
const MAX_HEADER_PACKETS = 200;

const PLAYABLE = new Set(['Vorbis', 'Opus', 'FLAC']);

/** Ogg's CRC: unlike ZIP's it's unreflected (polynomial 04C11DB7), starts at 0 and isn't inverted at the end. */
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
    let r = i << 24;
    for (let bit = 0; bit < 8; bit++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    return r >>> 0;
});

/** A page's CRC, which is taken with the CRC's own four bytes as zero. */
export function pageCrc(data: Uint8Array, offset: number, length: number): number {
    let crc = 0;
    for (let i = 0; i < length; i++) {
        const byte = i >= 22 && i < 26 ? 0 : data[offset + i];
        crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]) >>> 0;
    }
    return crc;
}

/** A packet's pieces in the file; pages come between them when it spans several. */
type Packet = [offset: number, length: number][];

/** What one page has of a packet. */
interface Piece {
    /** Which of its stream's packets it is, or -1 when the page with its start is missing. */
    packet: number;
    offset: number;
    length: number;
    /** How much of the packet came before. */
    from: number;
    /** Whether the packet ends here. */
    ends: boolean;
}

interface Stream {
    serial: number;
    packets: number;
    lastGranule: number;
    ended: boolean;
    nextSequence: number;
    /** The first packets, which are the headers. */
    head: Packet[];
    /** Whether the packets are still kept as headers. */
    heading: boolean;
    /** The packet that goes on in the next page. */
    open: Packet | null;
    openBytes: number;
}

interface Page {
    offset: number;
    header: number;
    length: number;
    stream: Stream;
    crcOk: boolean;
    pieces: Piece[];
}

function joined(data: Uint8Array, packet: Packet): Uint8Array {
    if (packet.length === 1) return data.subarray(packet[0][0], packet[0][0] + packet[0][1]);
    const out = new Uint8Array(packet.reduce((sum, [, size]) => sum + size, 0));
    let at = 0;
    for (const [offset, size] of packet) {
        out.set(data.subarray(offset, offset + size), at);
        at += size;
    }
    return out;
}

const isPage = (data: Uint8Array, at: number) => data[at] === 0x4f && data[at + 1] === 0x67 && data[at + 2] === 0x67 && data[at + 3] === 0x53;

/** Whether a stream's headers go on after the last one kept: up to three, and for FLAC until its first frame. */
function headersGoOn(data: Uint8Array, { head }: Stream): boolean {
    if (head.length < HEADER_PACKETS) return true;
    const [first] = head[0][0] ?? [0];
    const [last, size] = head.at(-1)![0] ?? [0, 0];
    return data[first] === 0x7f && data[first + 1] === 0x46 && head.length < MAX_HEADER_PACKETS && isFlacBlock(data.subarray(last, last + size));
}

/** Where a page's position is in its stream, in the codec's own count, and in seconds. */
function position(codec: Codec, granule: number): string {
    if (granule === -1) return 'None';
    if (!codec.rate) return n(granule);
    // Theora's position is in two parts: the last key frame's number, then the frames since.
    const count = codec.kind === 'video' ? Math.floor(granule / 2 ** codec.shift) + (granule % 2 ** codec.shift) : granule;
    return `${plural(count, codec.kind === 'video' ? 'frame' : 'sample')}, ${secondsAt(codec, granule).toFixed(2)} s`;
}

function secondsAt(codec: Codec, granule: number): number {
    if (!codec.rate || granule <= 0) return 0;
    if (codec.kind === 'video') return (Math.floor(granule / 2 ** codec.shift) + (granule % 2 ** codec.shift)) / codec.rate;
    return Math.max(0, granule - codec.skip) / codec.rate;
}

/** A page's header: which stream it's from, how far that has got, and how long its packets are. */
function pageHeader(data: Uint8Array, page: Page, codec: Codec): Field {
    const r = new FieldReader(data, page.offset);
    r.group(
        'Page header',
        undefined,
        () => {
            r.fixed('Signature', 'capture_pattern', 4, 'Starts every page, so a player can find the next one after damage.');
            r.u8('Version', 'stream_structure_version', { note: 'Always 0.' });
            r.bits(
                'Flags',
                'header_type_flag',
                1,
                [
                    [0, 1, 'Goes on from the page before', 'continued packet', 'Its first packet started on an earlier page.'],
                    [1, 1, 'First page of its stream', 'bos', 'The beginning of the stream.'],
                    [2, 1, 'Last page of its stream', 'eos', 'The end of the stream.'],
                ],
                'Where the page is in its stream.'
            );
            const granule = granuleAt(data, r.at);
            r.push(
                field(
                    'Position',
                    r.at,
                    8,
                    position(codec, granule),
                    granule === -1 ? 'No packet ends on this page, so there’s nothing to count.' : 'How far the stream has got by the end of this page. Players use it to jump around.',
                    'granule_position',
                    String(granule)
                )
            );
            r.at += 8;
            r.u32('Stream', 'bitstream_serial_number', { note: 'Which stream the page belongs to: any number, as long as each stream has its own.', hex: true });
            r.u32('Page number', 'page_sequence_number', { note: 'Counts the stream’s pages from 0, so a missing one shows.' });
            r.u32('Checksum', 'CRC_checksum', { note: 'Shows damage to the page.', show: (v) => `0x${hex(v)}${page.crcOk ? '' : ' (wrong)'}` });
            const count = r.u8('Segments', 'number_page_segments', { note: 'How many lengths are in the table below.' });
            if (count) {
                const shown = [...data.subarray(r.at, r.at + Math.min(count, 16))].join(', ');
                r.push(
                    field(
                        'Segment lengths',
                        r.at,
                        count,
                        count > 16 ? `${shown}…` : shown,
                        'How long the packets are, in pieces of up to 255 bytes. A packet goes on until a piece that’s shorter than 255.',
                        'segment_table'
                    )
                );
                r.at += count;
            }
            return bytesLabel(page.header);
        },
        'Which stream the page is from, how far it has got, and how long its packets are.'
    );
    return r.fields[0];
}

const granuleAt = (data: Uint8Array, at: number) => Number(new DataView(data.buffer, data.byteOffset + at, 8).getBigInt64(0, true));

/** What a page has of one packet. */
function pieceField(data: Uint8Array, piece: Piece, codec: Codec): Field {
    const { packet, offset, length, from, ends } = piece;
    if (packet < 0) return field('Rest of a packet', offset, length, bytesLabel(length), 'Its start was on a page that’s missing.');
    const head: PacketSaid | undefined = codec.heads[packet];
    const said = head ?? (from ? { ...codec.data(new Uint8Array()), value: '', parts: [] } : codec.data(data.subarray(offset, offset + length)));
    const whole = !from && ends;
    const name = head ? said.name : `${said.name} ${n(packet - codec.heads.length + 1)}`;
    const note = whole ? said.note : from ? `${ends ? 'The rest' : 'More'} of a packet that started on an earlier page.` : `${said.note} It goes on in the stream’s next page.`;
    const children = said.parts.flatMap((f) => placeField(f, { to: offset, from: head ? from : 0, size: length }) ?? []);
    return {
        ...field(whole ? name : `${name} (part)`, offset, length, [said.value, head && whole ? '' : bytesLabel(length)].filter(Boolean).join(', '), note, said.term),
        ...(children.length ? { children } : {}),
    };
}

/** Each stream's last packet and its block's size, for Vorbis. */
type LastBlocks = Map<Stream, { packet: number; size: number }>;

/** A Vorbis packet's field, with how much sound it adds: a quarter of its block and of the one before's, where they overlap. */
function withSamples(data: Uint8Array, piece: Piece, codec: Codec, stream: Stream, last: LastBlocks, f: Field): Field {
    if (!codec.block || piece.from || piece.packet < codec.heads.length) return f;
    const size = codec.block(data.subarray(piece.offset, piece.offset + piece.length));
    if (!size) return f;
    const before = last.get(stream);
    last.set(stream, { packet: piece.packet, size });
    if (piece.packet === codec.heads.length) f.facts = [['Adds', 'Nothing yet: a block only plays where it overlaps the next']];
    else if (before?.packet === piece.packet - 1) {
        const samples = (before.size + size) / 4;
        f.facts = [['Adds', `${n(samples)} samples, ${((samples * 1000) / codec.rate).toFixed(1)} ms`]];
    }
    return f;
}

/** What a page holds, in a few words. */
function pageSays(page: Page, codec: Codec, streams: number, granule: number): string {
    const heads = page.pieces.filter((p) => p.packet >= 0 && p.packet < codec.heads.length).map((p) => `${codec.heads[p.packet].name.toLowerCase()}${p.from || !p.ends ? ' (part)' : ''}`);
    const others = page.pieces.length - heads.length;
    const when = others && codec.rate && granule > 0 ? `to ${secondsAt(codec, granule).toFixed(2)} s` : '';
    const text = [streams > 1 ? codec.name : '', ...heads, others ? plural(others, 'packet') : '', when].filter(Boolean).join(', ') || 'Empty';
    return text[0].toUpperCase() + text.slice(1);
}

const parser: FormatParser = {
    parse(data) {
        const b = new Bytes(data);
        const warnings: string[] = [];
        const streams = new Map<number, Stream>();
        /** The first pages, and the bytes between that aren't any. */
        const listed: (Page | Field)[] = [];
        let pages = 0;
        let badCrcs = 0;
        let gaps = 0;
        let mismatched = 0;
        let versions = 0;
        let at = 0;
        /** Where the pages that aren't listed start. */
        let unlisted = -1;
        let unlistedPages = 0;

        while (at + 27 <= data.length) {
            if (!isPage(data, at)) {
                let next = at + 1;
                while (next + 27 <= data.length && !isPage(data, next)) next++;
                if (next + 27 > data.length) break;
                if (warnings.length < 100) warnings.push(`Bytes ${n(at)} to ${n(next)} aren't an Ogg page.`);
                if (listed.length < MAX_PAGES) listed.push(field('Not a page', at, next - at, bytesLabel(next - at), 'Bytes that belong to no page. Players skip to the next page’s signature.'));
                else if (unlisted < 0) unlisted = at;
                at = next;
                continue;
            }
            const segments = data[at + 26];
            const headerLength = 27 + segments;
            let bodyLength = 0;
            for (let i = 0; i < segments; i++) bodyLength += b.u8(at + 27 + i);
            if (at + headerLength + bodyLength > data.length) {
                warnings.push(`The page at byte ${n(at)} runs past the end of the file; stopped there.`);
                break;
            }

            const flags = data[at + 5];
            const granule = granuleAt(data, at + 6);
            const [serial, sequence, crc] = [b.u32(at + 14), b.u32(at + 18), b.u32(at + 22)];
            const crcOk = pageCrc(data, at, headerLength + bodyLength) === crc;
            if (!crcOk) badCrcs++;
            if (data[at + 4]) versions++;

            let stream = streams.get(serial);
            if (!stream) {
                stream = { serial, packets: 0, lastGranule: -1, ended: false, nextSequence: sequence, head: [], heading: true, open: null, openBytes: 0 };
                streams.set(serial, stream);
            }
            /** Ends the packet that's open, or gives up on it when its next page is missing. */
            const close = (s: Stream) => {
                if (!s.open) return;
                if (s.heading) {
                    s.head.push(s.open);
                    s.heading = headersGoOn(data, s);
                }
                s.packets++;
                s.open = null;
                s.openBytes = 0;
            };
            const continues = !!(flags & 1);
            if (sequence !== stream.nextSequence) {
                gaps++;
                close(stream);
            } else if (stream.packets + (stream.open ? 1 : 0) && continues !== !!stream.open) {
                mismatched++;
                if (!continues) close(stream);
            }
            stream.nextSequence = (sequence + 1) >>> 0;
            if (granule !== -1) stream.lastGranule = granule;
            if (flags & 4) stream.ended = true;

            // Join the segments into packets, keeping where the first few are.
            const page: Page = { offset: at, header: headerLength, length: headerLength + bodyLength, stream, crcOk, pieces: [] };
            const keep = listed.length < MAX_PAGES;
            let lost = continues && !stream.open;
            let bodyAt = at + headerLength;
            let run = 0;
            for (let i = 0; i < segments; i++) {
                const lace = data[at + 27 + i];
                run += lace;
                if (lace === 255 && i < segments - 1) continue;
                const ends = lace < 255;
                if (keep) page.pieces.push({ packet: lost ? -1 : stream.packets, offset: bodyAt, length: run, from: stream.openBytes, ends });
                if (!lost) {
                    stream.open ??= [];
                    if (run > 0 && stream.heading) stream.open.push([bodyAt, run]);
                    stream.openBytes += run;
                    if (ends) close(stream);
                }
                if (ends) lost = false;
                bodyAt += run;
                run = 0;
            }

            pages++;
            if (keep) listed.push(page);
            else {
                if (unlisted < 0) unlisted = at;
                unlistedPages++;
            }
            at += headerLength + bodyLength;
        }
        if (!pages) throw new Error('No Ogg pages.');

        const all = [...streams.values()].map((stream, i) => {
            // A file cut short may leave a header unfinished.
            if (stream.open && stream.heading) stream.head.push(stream.open);
            return {
                stream,
                codec: identify(i < MAX_STREAMS ? stream.head.map((packet) => joined(data, packet)) : [], (message) => warnings.length < 100 && warnings.push(message), i < MAX_DETAILED),
            };
        });
        const codecs = new Map(all.map(({ stream, codec }) => [stream, codec]));
        const secondsOf = ({ stream, codec }: (typeof all)[number]) => secondsAt(codec, stream.lastGranule);
        const sound = all.filter(({ codec }) => codec.rate && codec.kind === 'sound');
        const video = all.filter(({ codec }) => codec.kind === 'video');
        const main = sound[0] ?? video[0] ?? all[0];
        const seconds = sound.length ? sound.reduce((sum, s) => sum + secondsOf(s), 0) : video.length ? secondsOf(video[0]) : 0;

        if (badCrcs) warnings.push(badCrcs === 1 ? '1 page fails its CRC.' : `${n(badCrcs)} pages fail their CRCs.`);
        if (gaps) warnings.push(`Pages are missing in ${plural(gaps, 'place')}.`);
        if (mismatched)
            warnings.push(
                `${plural(mismatched, 'page')} ${mismatched === 1 ? 'doesn’t' : 'don’t'} go on from the page before as ${mismatched === 1 ? 'its' : 'their'} flags say: packets may be damaged.`
            );
        if (versions)
            warnings.push(`${plural(versions, 'page')} ${versions === 1 ? 'has' : 'have'} a version other than 0, the only one there is: players may skip ${versions === 1 ? 'it' : 'them'}.`);
        if (all.some(({ stream }) => !stream.ended)) warnings.push('A stream has no last page, so the file may be cut short.');

        const budget = new Budget();
        let number = 0;
        const lastBlock: LastBlocks = new Map();
        const fields = listed.map((item): Field => {
            if (!('stream' in item)) return item;
            const codec = codecs.get(item.stream)!;
            const granule = granuleAt(data, item.offset + 6);
            const page: Field = {
                ...field(
                    `Page ${n(++number)}`,
                    item.offset,
                    item.length,
                    pageSays(item, codec, all.length, granule),
                    'A piece of one stream, checked by itself, so damage to one page doesn’t spoil the rest.',
                    'page'
                ),
            };
            if (budget.open) page.children = [pageHeader(data, item, codec), ...item.pieces.map((p) => withSamples(data, p, codec, item.stream, lastBlock, pieceField(data, p, codec)))];
            else page.note += ' Its parts aren’t shown: there are too many to show them all.';
            budget.take(page);
            return page;
        });
        if (unlisted >= 0) fields.push(field('More pages', unlisted, at - unlisted, `${n(unlistedPages)} more`, 'More of the same: there are too many to show one by one.', 'page'));
        // A page that runs past the end is all that's left; anything else after the pages isn't Ogg's.
        const broken = at < data.length && isPage(data, at);
        if (broken) fields.push(field('Cut-off page', at, data.length - at, bytesLabel(data.length - at), 'The file ends before this page does, so players skip it.', 'page'));

        const { codec } = main;
        const tagRows = new Map<string, string[]>();
        for (const [key, value] of codec.tags) {
            if (isPicture(key) || !value) continue;
            const name = key.toUpperCase();
            const row = tagRows.get(name);
            if (row) row.push(cut(value));
            else tagRows.set(name, [cut(value)]);
        }
        const kind = codec.kind === 'video' ? 'Video' : codec.kind === 'sound' ? 'Sound' : 'Ogg stream';
        return {
            title: codec.kind === 'other' ? kind : `${kind} (Ogg ${codec.name})`,
            summary: [
                ['Codec', codec.name],
                ...(seconds ? ([['Length', `${seconds.toFixed(2)} s`]] as [string, string][]) : []),
                ...video.slice(0, 1).map(({ codec: v }): [string, string] => ['Video', `${v.size}${v.rate ? `, ${Number(v.rate.toFixed(3))} frames per second` : ''}`]),
                ...(codec.rate && codec.kind === 'sound' ? ([['Sample rate', `${n(codec.rate)} Hz`]] as [string, string][]) : []),
                ...(codec.channels ? ([['Channels', n(codec.channels)]] as [string, string][]) : []),
                ...(seconds ? ([['Bit rate', `${n(Math.round((data.length * 8) / seconds / 1000))} kbit/s (average)`]] as [string, string][]) : []),
                ...(all.length > 1 ? ([['Streams', all.length > 20 ? n(all.length) : all.map((s) => s.codec.name).join(', ')]] as [string, string][]) : []),
                ...[...tagRows].map(([name, values]): [string, string] => [name, values.join('; ')]),
            ],
            fields,
            end: broken ? data.length : at,
            ...(PLAYABLE.has(codec.name) && sound.length
                ? { preview: { kind: 'audio' as const, wav: data, mime: 'audio/ogg', sampleRate: codec.rate, channels: codec.channels, bits: codec.bits, seconds } }
                : {}),
            warnings,
        };
    },
};

export default parser;
