import { describe, expect, it } from 'vitest';
import type { Field } from '../../core/types';
import { detect } from '../index';
import { allFields, expectTiled, fieldAt, says } from '../../testing/fields.test-util';
import ogg, { pageCrc } from './index';
import { theoraSetupPacket, vorbisSetupPacket, type VorbisChange } from './setup.test-util';

const enc = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

function le32(value: number): Uint8Array {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value, true);
    return out;
}

interface PageSpec {
    flags?: number;
    granule?: number;
    serial?: number;
    sequence: number;
    /** Each is a whole segment run; `open` leaves the last one unfinished, to go on in the next page. */
    packets: Uint8Array[];
    open?: boolean;
}

function page({ flags = 0, granule = 0, serial = 1, sequence, packets, open }: PageSpec): Uint8Array {
    const lacing: number[] = [];
    packets.forEach((packet, i) => {
        let left = packet.length;
        while (left >= 255) {
            lacing.push(255);
            left -= 255;
        }
        if (!(open && i === packets.length - 1)) lacing.push(left);
    });
    const header = new Uint8Array(27 + lacing.length);
    header.set(enc.encode('OggS'));
    header[5] = flags;
    const view = new DataView(header.buffer);
    view.setBigInt64(6, BigInt(granule), true);
    view.setUint32(14, serial, true);
    view.setUint32(18, sequence, true);
    header[26] = lacing.length;
    header.set(lacing, 27);
    const out = concat(header, ...packets);
    view.setUint32(22, pageCrc(out, 0, out.length), true);
    out.set(header.subarray(22, 26), 22);
    return out;
}

function vorbisIdent(rate: number, channels: number): Uint8Array {
    const out = new Uint8Array(30);
    out[0] = 1;
    out.set(enc.encode('vorbis'), 1);
    out[11] = channels;
    const view = new DataView(out.buffer);
    view.setUint32(12, rate, true);
    view.setInt32(20, 128000, true);
    out[28] = 0xb8;
    out[29] = 1;
    return out;
}

function commentBlock(tags: string[]): Uint8Array {
    const vendor = enc.encode('test vendor');
    return concat(le32(vendor.length), vendor, le32(tags.length), ...tags.flatMap((t) => [le32(enc.encode(t).length), enc.encode(t)]));
}

const vorbisComment = (tags: string[]) => concat(Uint8Array.from([3]), enc.encode('vorbis'), commentBlock(tags));

function vorbisFile(tags: string[], { rate = 44100, channels = 2, granule = 88200 } = {}): Uint8Array {
    return concat(
        page({ flags: 2, sequence: 0, packets: [vorbisIdent(rate, channels)] }),
        page({ sequence: 1, granule: -1, packets: [vorbisComment(tags), Uint8Array.from(vorbisSetupPacket())] }),
        page({ flags: 4, sequence: 2, granule, packets: [new Uint8Array(10)] })
    );
}

const parse = (data: Uint8Array) => ogg.parse(data, { name: null, names: [] });
const summary = (data: Uint8Array) => Object.fromEntries(parse(data).summary);

describe('Ogg', () => {
    it('computes the same page CRC as a real encoder', () => {
        // The first page of a Vorbis file written by FFmpeg, as is.
        const real = Uint8Array.from(
            '4f67675300020000000000000000d43ae91a00000000ee3c08ff011e01766f72626973000000000122560000000000001e9d000000000000a901'.match(/../g)!.map((pair) => parseInt(pair, 16))
        );
        expect(real.length).toBe(58);
        expect(pageCrc(real, 0, real.length)).toBe(new DataView(real.buffer).getUint32(22, true));
    });

    it('is found by its signature, whatever the name', () => {
        expect(detect(vorbisFile([]), 'x.ogg').id).toBe('ogg');
        expect(detect(vorbisFile([]), null).id).toBe('ogg');
        expect(detect(new Uint8Array(40), 'x.bin').id).not.toBe('ogg');
    });

    it('reads Vorbis: rate, channels, length and tags', () => {
        const data = vorbisFile(['TITLE=Hell March (Remastered)', 'ARTIST=Frank Klepacki', 'artist=Someone Else', 'TITLE2=Ünï']);
        const parsed = parse(data);
        expect(parsed.title).toBe('Sound (Ogg Vorbis)');
        const rows = Object.fromEntries(parsed.summary);
        expect(rows).toMatchObject({
            Codec: 'Vorbis',
            Length: '2.00 s',
            'Sample rate': '44,100 Hz',
            Channels: '2',
            TITLE: 'Hell March (Remastered)',
            ARTIST: 'Frank Klepacki; Someone Else',
            TITLE2: 'Ünï',
        });
        expect(parsed.warnings).toEqual([]);
        expect(parsed.preview).toMatchObject({ kind: 'audio', mime: 'audio/ogg', sampleRate: 44100, channels: 2, seconds: 2 });
    });

    it('rejoins tags spanning pages, and marks the file ranges they came from', () => {
        const long = `COMMENT=${'x'.repeat(600)}`;
        const packet = vorbisComment(['TITLE=Span', long]);
        const [a, c] = [packet.subarray(0, 510), packet.subarray(510)];
        const data = concat(
            page({ flags: 2, sequence: 0, packets: [vorbisIdent(44100, 2)] }),
            page({ sequence: 1, granule: -1, packets: [a], open: true }),
            page({ flags: 5, sequence: 2, granule: 44100, packets: [c] })
        );
        const parsed = parse(data);
        expect(parsed.warnings).toEqual([]);
        expect(Object.fromEntries(parsed.summary).TITLE).toBe('Span');
        const title = fieldAt(parsed.fields, 'Page 2', 'Comments (part)', 'Title');
        // The long tag is in pages 2 and 3, and its text is broken where they meet.
        expect(fieldAt(parsed.fields, 'Page 2', 'Comments (part)').children!.at(-1)!.name).toBe('COMMENT (part)');
        expect(fieldAt(parsed.fields, 'Page 3', 'Comments (part)', 'COMMENT (part)').offset).toBe(data.length - c.length);
        expectTiled(parsed.fields, 0, data.length);
        expect(new TextDecoder().decode(data.subarray(title.offset + 4, title.offset + title.length))).toBe('TITLE=Span');
    });

    it('describes a picture tag instead of showing it', () => {
        const parsed = parse(vorbisFile(['METADATA_BLOCK_PICTURE=AAAA']));
        expect(Object.keys(Object.fromEntries(parsed.summary))).not.toContain('METADATA_BLOCK_PICTURE');
        expect(fieldAt(parsed.fields, 'Page 2', 'Comments', 'Picture').value).toMatch(/Base64/);
    });

    it('reads Opus, taking the pre-skip off the length', () => {
        const head = new Uint8Array(19);
        head.set(enc.encode('OpusHead'));
        head[8] = 1;
        head[9] = 2;
        new DataView(head.buffer).setUint16(10, 312, true);
        new DataView(head.buffer).setUint32(12, 44100, true);
        const data = concat(
            page({ flags: 2, sequence: 0, packets: [head] }),
            page({ sequence: 1, granule: -1, packets: [concat(enc.encode('OpusTags'), commentBlock(['TITLE=Op']))] }),
            page({ flags: 4, sequence: 2, granule: 48312, packets: [new Uint8Array(4)] })
        );
        expect(summary(data)).toMatchObject({ Codec: 'Opus', 'Sample rate': '48,000 Hz', Length: '1.00 s', TITLE: 'Op' });
    });

    it('reads FLAC in Ogg: rate, channels and bits from the packed fields', () => {
        const head = new Uint8Array(51);
        head[0] = 0x7f;
        head.set(enc.encode('FLAC'), 1);
        head[5] = 1;
        head.set(enc.encode('fLaC'), 9);
        // 44100 Hz (0x0AC44), 2 channels (1), 16 bits (15).
        head.set([0x0a, 0xc4, 0x42, 0xf0], 27);
        const comment = concat(Uint8Array.from([4, 0, 0, 0]), commentBlock(['TITLE=Fl']));
        const data = concat(
            page({ flags: 2, sequence: 0, packets: [head] }),
            page({ sequence: 1, granule: -1, packets: [comment] }),
            page({ flags: 4, sequence: 2, granule: 44100, packets: [new Uint8Array(4)] })
        );
        expect(summary(data)).toMatchObject({ Codec: 'FLAC', 'Sample rate': '44,100 Hz', Channels: '2', Length: '1.00 s', TITLE: 'Fl' });
        expect(parse(data).preview).toMatchObject({ kind: 'audio', bits: 16 });
    });

    it('describes video without offering a player', () => {
        const parsed = parse(
            concat(page({ flags: 2, sequence: 0, packets: [concat(Uint8Array.from([0x80]), enc.encode('theora'), new Uint8Array(30))] }), page({ flags: 4, sequence: 1, packets: [new Uint8Array(4)] }))
        );
        expect(parsed.title).toBe('Video (Ogg Theora)');
        expect(parsed.preview).toBeUndefined();
    });

    it('lists every stream, and goes by the sound when there is video too', () => {
        const data = concat(
            page({ flags: 2, serial: 7, sequence: 0, packets: [concat(Uint8Array.from([0x80]), enc.encode('theora'), new Uint8Array(30))] }),
            page({ flags: 2, serial: 9, sequence: 0, packets: [vorbisIdent(22050, 1)] }),
            page({ flags: 4, serial: 7, sequence: 1, granule: 100, packets: [new Uint8Array(4)] }),
            page({ flags: 4, serial: 9, sequence: 1, granule: 22050, packets: [new Uint8Array(4)] })
        );
        expect(summary(data)).toMatchObject({ Codec: 'Vorbis', Streams: 'Theora, Vorbis', Length: '1.00 s' });
    });

    it('says when a page is damaged, missing or cut off', () => {
        const flipped = vorbisFile(['TITLE=A']);
        flipped[flipped.length - 1] ^= 1;
        expect(parse(flipped).warnings.join()).toMatch(/1 page fails its CRC/);

        const missing = concat(page({ flags: 2, sequence: 0, packets: [vorbisIdent(44100, 2)] }), page({ flags: 4, sequence: 5, granule: 44100, packets: [new Uint8Array(4)] }));
        expect(parse(missing).warnings.join()).toMatch(/missing in 1 place/);

        const whole = vorbisFile(['TITLE=A']);
        const warnings = parse(whole.subarray(0, whole.length - 3)).warnings.join();
        expect(warnings).toMatch(/runs past the end/);
        expect(warnings).toMatch(/may be cut short/);
    });

    it('skips junk between pages', () => {
        const first = page({ flags: 2, sequence: 0, packets: [vorbisIdent(44100, 2)] });
        const data = concat(first, new Uint8Array(5), page({ flags: 4, sequence: 1, granule: 44100, packets: [new Uint8Array(40)] }));
        const parsed = parse(data);
        expect(parsed.warnings.join()).toMatch(/aren't an Ogg page/);
        expect(Object.fromEntries(parsed.summary).Length).toBe('1.00 s');
    });

    it('refuses a file with no pages', () => {
        expect(() => parse(new Uint8Array(64))).toThrow(/No Ogg pages/);
    });

    /** Fields packed bit by bit: each starts where the last ended, or in its last byte. */
    const expectPacked = (fields: Field[], from: number, to: number) => {
        let p = from;
        for (const f of fields) {
            expect([p, p - 1]).toContain(f.offset);
            p = f.offset + f.length;
            if (f.children) expectPacked(f.children, f.offset, p);
        }
        expect(p).toBe(to);
    };
    const withSetup = (setup: number[], sound: number[][] = [[2]]) =>
        concat(
            page({ flags: 2, sequence: 0, packets: [vorbisIdent(48000, 2)] }),
            page({ sequence: 1, granule: 0, packets: [vorbisComment([]), Uint8Array.from(setup)] }),
            page({ flags: 4, sequence: 2, granule: 1152, packets: sound.map((s) => Uint8Array.from(s)) })
        );

    it('reads Vorbis’s setup: codebooks, floors, residues, mappings and modes', () => {
        const r = parse(withSetup(vorbisSetupPacket()));
        expect(r.warnings).toEqual([]);
        const setup = fieldAt(r.fields, 'Page 2', 'Setup');
        expect(setup.value).toBe('2 codebooks');
        expectPacked(setup.children!, setup.offset, setup.offset + setup.length);
        expect(allFields([setup]).filter((f) => !f.note)).toEqual([]);
        const first = fieldAt(setup.children!, 'Codebooks', 'Codebook 0', 'Code lengths');
        expect(first).toMatchObject({
            value: '3 codes of 1 to 2 bits',
            facts: [
                ['By entry', '1, 2, –, 2'],
                ['1 bit', '1 code'],
                ['2 bits', '2 codes'],
            ],
        });
        const second = fieldAt(setup.children!, 'Codebooks', 'Codebook 1');
        expect(says(second)).toMatchObject({ 'Code lengths': '9 codes of 3 to 4 bits', 'Lowest value': '-0.5', Step: '1.5', Values: '-0.5, 1, 2.5' });
        expect(fieldAt(setup.children!, 'Floors', 'Floor 0')).toMatchObject({ value: 'Lines between 4 points' });
        expect(says(fieldAt(setup.children!, 'Floors', 'Floor 0')).Places).toBe('4, 9');
        expect(says(fieldAt(setup.children!, 'Residues', 'Residue 0'))).toMatchObject({ 'Class 0: passes': 'None: silent', 'Class 1: passes': '1', 'Class 1, pass 1: codebook': '1' });
        expect(fieldAt(setup.children!, 'Mappings', 'Mapping 0', 'Pair').value).toBe('Channels 0 and 1');
        expect(fieldAt(setup.children!, 'Modes', 'Mode 1').value).toBe('Long blocks');
    });

    it('says which of its two sizes each Vorbis block has, and how much sound it adds', () => {
        // Short (256), then long (2,048) with a short one before and a long one after, then long.
        const r = parse(withSetup(vorbisSetupPacket(), [[0b0000], [0b1010], [0b1110]]));
        const sounds = fieldAt(r.fields, 'Page 3').children!.slice(1);
        expect(sounds.map((f) => f.value)).toEqual(['Short block of 256 samples, 1 byte', 'Long block of 2,048 samples, 1 byte', 'Long block of 2,048 samples, 1 byte']);
        expect(sounds.map((f) => f.facts![0][1])).toEqual(['Nothing yet: a block only plays where it overlaps the next', '576 samples, 12.0 ms', '1,024 samples, 21.3 ms']);
        expect(says(sounds[1].children![0])).toMatchObject({ Mode: '1 (long blocks)', 'Block before': 'Short', 'Block after': 'Long' });
    });

    it.each<[string, VorbisChange, RegExp]>([
        ['codes left over', { lengths: [1, 2, 0, 3] }, /Codebook 0’s codes leave some patterns of bits with no meaning/],
        ['too many codes', { lengths: [1, 1, 1, 2] }, /Codebook 0’s codes are too many for their lengths/],
        ['a damaged codebook', { mark: 0x564341 }, /Codebook 1 doesn’t start with its mark/],
        ['an unknown kind of values', { lookup: 3 }, /gives values in a way Vorbis doesn’t have \(3\)/],
        ['a placeholder', { placeholder: 1 }, /placeholders for time transforms aren’t empty/],
        ['an unknown floor', { floorType: 2 }, /Floor 0 is of a type Vorbis doesn’t have \(2\)/],
        ['a floor’s missing codebook', { floorBook: 7 }, /Floor 0 uses codebook 7, but there are only 2 codebooks: .* read past its list/],
        ['two points in one place', { places: [4, 4] }, /Floor 0 has two points in one place/],
        ['an unknown residue', { residueType: 3 }, /Residue 0 is of a type/],
        ['more classes than codes', { classbook: 0, lengths: [1] }, /more ways to pick its classes than codebook 0 has codes/],
        ['a codebook with no values', { valueBook: 0 }, /packs values with codebook 0, which has none/],
        ['an unknown mapping', { mappingType: 1 }, /Mapping 0 is of a type/],
        ['a channel paired with itself', { pair: [1, 1] }, /pairs channel 1 with 1, which is itself/],
        ['a missing floor', { floor: 3 }, /Mapping 0 uses floor 3, which isn’t there/],
        ['an unknown window', { window: 1 }, /Mode 0 asks for something Vorbis doesn’t have/],
        ['a missing mapping', { mapping: 2 }, /Mode 0 uses mapping 2, which isn’t there/],
        ['no end mark', { end: 0 }, /setup header has no end mark/],
    ])('says when a Vorbis setup has %s', (_, change, message) => {
        expect(parse(withSetup(vorbisSetupPacket(change))).warnings.join(' ')).toMatch(message);
    });

    it('stops at the end of a Vorbis setup that’s cut short, and lets a codebook of one code be', () => {
        const r = parse(withSetup(vorbisSetupPacket().slice(0, 60)));
        expect(r.warnings).toEqual(['The setup header ends before its tables do: players refuse it.']);
        expect(parse(withSetup(vorbisSetupPacket({ lengths: [1, 0, 0, 0] }))).warnings).toEqual([]);
        // A codebook that claims 16 million entries in a few bytes.
        const claims = vorbisSetupPacket();
        claims.splice(13, 3, 255, 255, 255);
        expect(parse(withSetup(claims)).warnings).toEqual(['The setup header ends before its tables do: players refuse it.']);
    });

    const theora = (setup: number[]) => {
        const ident = [0x80, ...enc.encode('theora'), 3, 2, 1, 0, 4, 0, 3, 0, 0, 64, 0, 0, 48, 0, 0, 0, 0, 0, 25, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 128, 192];
        const comment = concat(Uint8Array.from([0x81]), enc.encode('theora'), commentBlock([]));
        return parse(concat(page({ flags: 2, sequence: 0, packets: [Uint8Array.from(ident)] }), page({ flags: 4, sequence: 1, packets: [comment, Uint8Array.from(setup)] })));
    };

    it('reads Theora’s setup: scales, matrices, which is used when, and the codes', () => {
        const r = theora(theoraSetupPacket());
        expect(r.warnings).toEqual([]);
        const setup = fieldAt(r.fields, 'Page 2', 'Setup');
        expectPacked(setup.children!, setup.offset, setup.offset + setup.length);
        expect(allFields([setup]).filter((f) => !f.note)).toEqual([]);
        expect(fieldAt(setup.children!, 'Detail scale').value).toBe('252 at the lowest quality, 0 at the highest');
        expect(fieldAt(setup.children!, 'Matrices').value).toBe('2 matrices');
        const when = fieldAt(setup.children!, 'Which matrix when').children!;
        expect(when.map((f) => f.value)).toEqual([
            'Matrix 0, 1 at quality 40, 0 at quality 63',
            'As the one before',
            'As the one before',
            'As for key frames, brightness',
            'As the one before',
            'As the one before',
        ]);
        const table = fieldAt(setup.children!, 'Codes for a block’s average color', 'Table 0');
        expect(table).toMatchObject({
            value: '3 codes of 1 to 2 bits',
            facts: [
                ['0', '1'],
                ['10', '−1'],
                ['11', 'End of block'],
            ],
        });
    });

    it('says when Theora’s tables would overrun a careless player', () => {
        expect(theora(theoraSetupPacket({ step: 63 })).warnings.join()).toMatch(/matrices past quality 63/);
        expect(theora(theoraSetupPacket({ tree: [...new Array(33).fill(-1), 9] })).warnings.join()).toMatch(/code longer than 32 bits/);
        // Five splits deep on every side is 32 codes; one more split makes 33.
        const full = (depth: number): number[] => (depth ? [-1, ...full(depth - 1), ...full(depth - 1)] : [9]);
        expect(theora(theoraSetupPacket({ tree: full(5) })).warnings).toEqual([]);
        expect(theora(theoraSetupPacket({ tree: [-1, ...full(5), 9] })).warnings.join()).toMatch(/more than 32 codes/);
        expect(theora(theoraSetupPacket().slice(0, 300)).warnings).toEqual(['The setup header ends before its tables do: players refuse it.']);
    });
});
