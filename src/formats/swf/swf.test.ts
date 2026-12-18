import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../../core/types';
import { abcSample, flashMovie, flashMovieAs2, SwfBitWriter, swfMovie, swfRect, swfShapeRecords, swfTag } from '../../testing/samples';
import { detect } from '../index';
import pbj from '../pbj';
import sfnt from '../font';
import wavParser from '../wav';
import { typeEntries } from '../../lib/inspect';
import { decodeSwfAdpcm } from './assets';
import swf from './index';

const samples = join(__dirname, '../../../samples/flash');

/** The first field with the spec's name for it (its term). */
const find = (fields: Field[], term: string): Field | undefined => {
    for (const f of fields) {
        if (f.term === term) return f;
        const inside = f.children && find(f.children, term);
        if (inside) return inside;
    }
};
/** Every field with the spec's name for it. */
const all = (fields: Field[], term: string, out: Field[] = []): Field[] => {
    for (const f of fields) {
        if (f.term === term) out.push(f);
        if (f.children) all(f.children, term, out);
    }
    return out;
};
const parse = (data: Uint8Array) => swf.parse(data, { name: 'movie.swf', names: [] }) as Parsed;
const u16 = (v: number) => [v & 0xff, v >> 8];

/** Each byte in a field without children, and each field inside its parent. Bit fields share their bytes, so bytes may be in more than one. */
function marked(r: Parsed, length: number) {
    const hits = new Uint8Array(length);
    const outside: string[] = [];
    const walk = (list: Field[], parent: Field | null) => {
        for (const f of list) {
            if (parent && (f.offset < parent.offset || f.offset + f.length > parent.offset + parent.length)) outside.push(f.name);
            if (f.children?.length) walk(f.children, f);
            else for (let i = f.offset; i < f.offset + f.length; i++) hits[i]++;
        }
    };
    walk(r.fields, null);
    return { unmarked: hits.filter((h) => h === 0).length, outside };
}

/** A movie of a DefineShape (ID 1) with one solid fill and these records (`fillBits` bits per fill style index), then a ShowFrame. */
const shapeMovie = (records: number[], fillBits = 1) => swfMovie([swfTag(2, [...u16(1), ...swfRect(0, 200, 0, 200), 1, 0x00, 255, 0, 0, 0, fillBits << 4, ...records]), swfTag(1, [])]);

describe('generated movies', () => {
    it('reads an ActionScript 3 movie as JPEXS Free Flash Decompiler does', () => {
        const data = flashMovie();
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(marked(r, data.length)).toEqual({ unmarked: 0, outside: [] });
        // Every field without children has the spec's name for it.
        const unnamed = (fs: Field[]): string[] => fs.flatMap((f) => (f.children?.length ? unnamed(f.children) : f.term ? [] : [f.name]));
        expect(unnamed(r.fields)).toEqual([]);
        // What JPEXS FFDec 26.6 gives for the same bytes, in its swf2xml dump.
        const raw = (term: string) => all(r.fields, term).map((f) => Number(f.raw));
        expect(raw('ScaleX')[0]).toBeCloseTo(0.061035156);
        expect(raw('TranslateX').slice(0, 1)).toEqual([1000]);
        expect(raw('Ratio')).toEqual([0, 255]);
        expect(raw('ControlDeltaX')).toEqual([-500]);
        expect(raw('AnchorDeltaY')).toEqual([-500]);
        expect(raw('FontAscent')).toEqual([18000]);
        expect(raw('FontKerningAdjustment')).toEqual([-1000]);
        expect(raw('GlyphAdvance')).toEqual([256, 200]);
        expect(raw('Angle')).toEqual([0.785400390625]);
        expect(raw('Strength')).toEqual([1, 2]);
        expect(find(r.fields, 'DefineFont3')?.value).toBe('#4 "Chimera", 2 glyphs');
        expect(find(r.fields, 'DefineText2')?.value).toBe('#5: "AB"');
        expect(find(r.fields, 'abcFile')?.value).toBe('ABC 46.16: 1 class, 3 methods');
        expect(find(r.fields, 'class_count')?.value).toBe('1');
    });

    it('reads an ActionScript 2 movie: actions counted, not listed', () => {
        const data = flashMovieAs2();
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(marked(r, data.length)).toEqual({ unmarked: 0, outside: [] });
        expect(r.summary).toEqual(
            expect.arrayContaining([
                ['Scripting', 'ActionScript 1/2'],
                ['Frames', '2 at 24 fps'],
                ['Protection', 'Debugging enabled'],
            ])
        );
        expect(r.fields.filter((f) => f.name.startsWith('Frame ')).length).toBe(2);
        expect(find(r.fields, 'DefineFontInfo2')?.value).toBe('#1 "Arial"');
        expect(all(r.fields, 'PlaceObject2').at(-1)?.value).toBe('#6, depth 1, “mc”');
    });
});

describe('metadata', () => {
    const preview = (text: string) => {
        const r = parse(swfMovie([swfTag(77, [...new TextEncoder().encode(text), 0]), swfTag(1, [])]));
        return r.preview?.kind === 'stack' ? r.preview.items.find((i) => i.title === 'Metadata')?.preview : undefined;
    };

    it('highlights RDF metadata as XML', () => {
        const rdf = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/>';
        expect(preview(rdf)).toEqual({ kind: 'text', text: rdf, language: 'xml' });
        // And in the Structure view, the field's value.
        expect(find(parse(swfMovie([swfTag(77, [...new TextEncoder().encode(rdf), 0]), swfTag(1, [])])).fields, 'Metadata')?.children?.at(-1)?.language).toBe('xml');
    });

    it('shows metadata that isn’t XML as plain text', () => {
        expect(preview('made by hand')).toEqual({ kind: 'text', text: 'made by hand' });
        expect(find(parse(swfMovie([swfTag(77, [...new TextEncoder().encode('made by hand'), 0]), swfTag(1, [])])).fields, 'Metadata')?.children?.at(-1)?.language).toBeUndefined();
    });
});

describe('refusals', () => {
    it('refuses a file with no SWF signature', () => {
        expect(() => parse(Uint8Array.from([0x47, 0x57, 0x53, 10, 0, 0, 0, 0]))).toThrow('No SWF signature');
    });

    it('refuses a header cut short', () => {
        expect(() => parse(Uint8Array.from([0x46, 0x57, 0x53, 10]))).toThrow('too short for a SWF header');
    });
});

describe('compressed movies', () => {
    const plain = swfMovie([swfTag(9, [0x33, 0x66, 0x99]), swfTag(1, [])], { version: 6 });
    const cws = (version = 6) => Uint8Array.from([0x43, 0x57, 0x53, version, ...plain.subarray(4, 8), ...deflateSync(plain.subarray(8))]);

    it('inflates a zlib movie and checks its Adler-32', () => {
        const r = parse(cws());
        expect(r.warnings).toEqual([]);
        expect(r.entries?.[0].data).toEqual(plain);
        expect(find(r.fields, 'ADLER32')).toBeDefined();
    });

    it('warns when the Adler-32 check is wrong', () => {
        const data = cws();
        data[data.length - 1] ^= 1;
        expect(parse(data).warnings).toEqual([expect.stringContaining('Adler-32 check is')]);
    });

    it('warns of zlib in a movie older than SWF 6', () => {
        expect(parse(cws(5)).warnings).toEqual(['It’s compressed with zlib, which SWF 5 can’t be: SWF 6 was the first.']);
    });

    it('decompresses an LZMA movie', () => {
        // A 35-byte SWF 13 (FileAttributes, a background, ShowFrame, End), compressed by Python's lzma module (liblzma).
        const hex = '5a57530d23000000240000005d000001000037fffde9e3ea88d50084c07f3535b35473d7ecb05b3250d1f169a2da7fffff546c0000';
        const r = parse(Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16)));
        expect(r.title).toBe('Flash movie (SWF 13, LZMA-compressed)');
        expect(r.warnings).toEqual([]);
        expect(parse(r.entries![0].data).summary).toContainEqual(['Background', '#336699']);
    });
});

describe('warnings', () => {
    const warnings = (data: Uint8Array) => parse(data).warnings;

    it('a file length that disagrees', () => {
        const data = swfMovie([swfTag(1, [])]);
        expect(warnings(Uint8Array.from([...data, 0]))).toEqual([`The header says the file is ${data.length} bytes, but it’s ${data.length + 1} bytes.`]);
    });

    it('no End tag', () => {
        const data = swfMovie([swfTag(1, [])]).slice(0, -2);
        data[4] -= 2;
        expect(warnings(data)).toEqual(['The movie has no End tag, so it may have been cut short.']);
    });

    it('a tag past the end of the movie', () => {
        const data = swfMovie([swfTag(1, [])]);
        const cut = Uint8Array.from([...data.slice(0, -4), ...u16((9 << 6) | 3), 0x33]);
        cut[4] = cut.length;
        expect(warnings(cut)).toContain('Tag 1 (SetBackgroundColor) says it’s 3 bytes, past the end of the movie: it’s been cut short.');
    });

    it('frames that disagree with the header', () => {
        expect(warnings(swfMovie([swfTag(1, [])], { frames: 3 }))).toEqual(['The header says the movie has 3 frames, but it has 1.']);
    });

    it('an unknown tag', () => {
        expect(warnings(swfMovie([swfTag(200, [1, 2]), swfTag(1, [])]))).toEqual(['A tag has a code the SWF spec doesn’t have.']);
    });

    it('a tag from a later version', () => {
        expect(warnings(swfMovie([swfTag(64, [0, 0, 0]), swfTag(1, [])], { version: 5 }))).toEqual([
            'It has tags from later SWF versions than its own (5): EnableDebugger2 (SWF 6). A movie made for its version can’t have them.',
        ]);
    });

    it('a definition in a sprite', () => {
        const sprite = [...u16(2), ...u16(1), ...swfTag(9, [0, 0, 0]), ...swfTag(1, []), ...swfTag(0, [])];
        expect(warnings(swfMovie([swfTag(39, sprite), swfTag(1, [])]))).toEqual(['Sprites have tags only the main timeline should: SetBackgroundColor.']);
    });

    it('bytes past what a tag holds', () => {
        expect(warnings(swfMovie([swfTag(9, [1, 2, 3, 4]), swfTag(1, [])]))).toEqual(['SetBackgroundColor (tag 1) has bytes past what the spec says it holds.']);
    });

    it('FileAttributes after the first tag', () => {
        expect(warnings(swfMovie([swfTag(9, [1, 2, 3]), swfTag(69, [0, 0, 0, 0]), swfTag(1, [])], { version: 8 }))).toEqual([
            'Its FileAttributes tag isn’t its first tag, as the spec says it must be from SWF 8.',
        ]);
    });

    it('a fill style the shape does not have', () => {
        // Fill style 3 of a shape with 1.
        const r = parse(shapeMovie(swfShapeRecords([{ move: [0, 0], fill0: 3 }, { to: [200, 0] }], 2, 0), 2));
        expect(r.warnings).toEqual(['A shape record picks a fill style its shape doesn’t have (in DefineShape #1).']);
    });

    it('shape records with no end record', () => {
        // A vertical line of 8-bit deltas: 16 bits exactly, so no padding to pass for an end record.
        const edge = new SwfBitWriter().ub(1, 1).ub(1, 1).ub(6, 4).ub(0, 1).ub(1, 1).sb(100, 8).done();
        expect(warnings(shapeMovie(edge))).toEqual([expect.stringContaining('Its shape records run past the end of the shape, with no end record.')]);
    });

    it('a character no tag defines', () => {
        expect(warnings(swfMovie([swfTag(26, [0x02, ...u16(1), ...u16(7)]), swfTag(1, [])]))).toEqual(['A tag uses a character no tag before it defines or imports (PlaceObject2 (tag 1)).']);
    });

    it('a character ID defined twice', () => {
        const square = (id: number) => swfTag(2, [...u16(id), ...swfRect(0, 20, 0, 20), 0, 0, 0x00, ...swfShapeRecords([], 0, 0)]);
        expect(warnings(swfMovie([square(1), square(1), swfTag(1, [])]))).toEqual(['A character ID is defined more than once (again by DefineShape (tag 2)).']);
    });

    it('actions with no end', () => {
        expect(warnings(swfMovie([swfTag(12, [0x07]), swfTag(1, [])]))).toEqual(['A list of actions has no 0 byte to end it (in DoAction).']);
    });

    describe('ActionScript 3', () => {
        /** A DoABC of an abcFile with nothing in it but one multiname, whose namespace is `ns`. */
        const abc = (major: number, ns: number, after: number[] = []) => [...u16(16), ...u16(major), 0, 0, 0, 1, 0, 0, 2, 0x07, ns, 0, 0, 0, 0, 0, 0, ...after];
        const movie = (body: number[]) => swfMovie([swfTag(69, [0x08, 0, 0, 0]), swfTag(82, [0, 0, 0, 0, 0, ...body]), swfTag(1, [])]);

        it('reads a class, its traits and method bodies', () => {
            const r = parse(movie(abcSample()));
            expect(r.warnings).toEqual([]);
            expect(all(r.fields, 'method_body_info').length).toBe(3);
        });

        it('an index past the end of its pool', () => {
            expect(warnings(movie(abc(46, 5)))).toEqual([expect.stringMatching(/^An index in ActionScript 3 data points past the end of what it indexes .*Flash Player would refuse it\.$/)]);
        });

        it('a version Flash Player does not read', () => {
            expect(warnings(movie(abc(48, 0)))).toEqual(['DoABC’s ActionScript 3 data has a version Flash Player doesn’t read (its major version is neither 46 nor 47).']);
        });

        it('bytes after the last method body', () => {
            expect(warnings(movie(abc(46, 0, [0xff])))).toEqual(['DoABC has bytes after the last method body.']);
        });
    });
});

describe('ADPCM', () => {
    it("reads 2-bit codes from each packet's first sample and index", () => {
        // Code size 0 (2 bits), sample 100, index 0, then codes 01 (up a step) and 11 (down).
        const bits = '00' + (100).toString(2).padStart(16, '0') + '000000' + '01' + '11';
        const bytes = Uint8Array.from(bits.padEnd(Math.ceil(bits.length / 8) * 8, '0').match(/.{8}/g)!, (b) => parseInt(b, 2));
        // Step 7: code 01 adds 7 + 3 (the last half step) and moves the index up 2, to step 9; code 11 takes 9 + 4 away.
        expect(Array.from(decodeSwfAdpcm(bytes, 1)).slice(0, 3)).toEqual([100, 110, 97]);
    });
});

describe.skipIf(!existsSync(samples))('sample movies', () => {
    const open = (name: string) => swf.parse(new Uint8Array(readFileSync(join(samples, name))), { name, names: [] });

    it("reads an uncompressed movie's tags, frame by frame", () => {
        const parsed = open('swf-v8.swf');
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Stage', '550 × 400 px'],
                ['Frames', '226 at 24 fps'],
                ['Background', '#333333'],
            ])
        );
        expect(parsed.fields.filter((f) => f.name.startsWith('Frame ')).length).toBe(226);
        expect(find(parsed.fields, 'DefineVideoStream')?.value).toBe('#40, 320 × 240, 218 frames, On2 VP6');
        expect(parsed.warnings).toEqual([]);
        // The movie first, to play in Ruffle, framed at the stage's size; then its metadata.
        const items = parsed.preview?.kind === 'stack' ? parsed.preview.items : [];
        expect(items.map((i) => i.title)).toEqual(['Movie', 'Metadata']);
        expect(items[0].preview).toEqual({ kind: 'flash', width: 550, height: 400 });
    });

    it('pulls out its bitmaps, sounds and video as files', () => {
        const files = typeEntries(open('swf-v8.swf').entries!).map((e) => [e.fileName, e.format.id]);
        expect(files).toEqual(
            expect.arrayContaining([
                ['sound 1 (ExportADPCM).wav', 'wav'],
                ['sound 3 (ExportSpeech).wav', 'wav'],
                ['sound 4 (ExportMP3).mp3', 'mp3'],
                ['image 6.jpg', 'jpeg'],
                // DefineBitsJPEG3 with a Flash 5 JPEG (an EOI and SOI in its middle), and its alpha.
                ['image 25.png', 'png'],
                ['stream.mp3', 'mp3'],
                ['video 40.flv', 'flv'],
            ])
        );
    });

    it('inflates a compressed movie and names assets by their classes', () => {
        const parsed = open('swf-v10-zlib.swf');
        expect(parsed.title).toBe('Flash movie (SWF 10, compressed)');
        const files = typeEntries(parsed.entries!).map((e) => e.fileName);
        expect(files[0]).toBe('uncompressed.swf');
        expect(files).toContain('binary 44 (Demov10_fla.MainTimeline_GrayScaleKernel).pbj');
        expect(files).toContain('font 43 (Demov10_fla.MainTimeline_AdobeArabicFullFont).otf');
        // Its structure is the header and the compressed data; the uncompressed movie has the tags.
        expect(parsed.fields.map((f) => f.name)).toEqual(['Header', 'Compressed movie']);
        const inner = swf.parse(parsed.entries![0].data, { name: null, names: [] });
        expect(find(inner.fields, 'SymbolClass')).toBeDefined();
        expect(marked(inner, inner.fields.at(-1)!.offset + inner.fields.at(-1)!.length)).toEqual({ unmarked: 0, outside: [] });
    });

    it('decodes Nellymoser speech: 109 blocks of 256 samples', () => {
        const sound = open('swf-v8.swf').entries!.find((e) => e.label === 'sound 3 (ExportSpeech)')!;
        const parsed = wavParser.parse(sound.data, { name: null, names: [] });
        expect(parsed.preview?.kind === 'audio' && Math.round(parsed.preview.seconds * 44100)).toBe(109 * 256);
        // FFmpeg's decode of it peaks at 0.671 (22,000 or so); the noise filling empty bands is random, so only roughly.
        const samples = new Int16Array(sound.data.buffer.slice(sound.data.byteOffset + 44, sound.data.byteOffset + sound.data.length));
        expect(Math.max(...samples.map(Math.abs))).toBeGreaterThan(21000);
        expect(Math.max(...samples.map(Math.abs))).toBeLessThan(23000);
    });

    it('disassembles the Pixel Bender kernel in its binary data', () => {
        const kernel = open('swf-v10-pixelbender.swf').entries!.find((e) => e.label.includes('GrayScaleKernel'))!;
        expect(detect(kernel.data, null).id).toBe('pbj');
        const parsed = pbj.parse(kernel.data, { name: null, names: [] });
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Name', 'GrayScale'],
                ['Vendor', 'Mike Chambers'],
                ['Instructions', '21'],
            ])
        );
        const text = parsed.preview?.kind === 'text' ? parsed.preview.text : '';
        expect(text).toContain('f2.xyzw = sampleNearest(texture 0, f0.xy)');
        expect(text).toContain('f0.z = 0.7154');
    });

    it('reads its embedded OpenType font and draws the glyphs', () => {
        const font = open('swf-v10-pixelbender.swf').entries!.find((e) => e.label.startsWith('font 42'))!;
        expect(typeEntries([font])[0].fileName).toBe('font 42 (FlashbugDemo_fla.MainTimeline_AdobeArabicFullFont).otf');
        const parsed = sfnt.parse(font.data, { name: null, names: [] });
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Family', 'Adobe Arabic'],
                ['Glyphs', '1,214'],
                ['Outlines', 'CFF'],
            ])
        );
        expect(parsed.warnings).toEqual([]);
        const sheet = parsed.preview?.kind === 'stack' ? parsed.preview.items[0].preview : undefined;
        if (sheet?.kind !== 'picture') throw new Error('expected a glyph sheet');
        // Some ink in the cells (glyphs drawn), not all of it (not filled solid).
        const dark = sheet.rgba.filter((v, i) => i % 4 === 0 && v < 128).length;
        expect(dark / (sheet.width * sheet.height)).toBeGreaterThan(0.02);
        expect(dark / (sheet.width * sheet.height)).toBeLessThan(0.3);
    });

    it('says when an obfuscator has been at it', () => {
        expect(open('swf-obfuscated-swfprotector.swf').summary).toContainEqual(['Obfuscated', "Yes: it has an obfuscator's tags"]);
    });
});
