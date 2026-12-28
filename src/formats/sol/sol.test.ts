import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../../core/types';
import { amf0, amf3, as2SharedObject, as3SharedObject, sharedObject } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import sol from './index';

const parse = (data: Uint8Array) => sol.parse(data, { name: 'save.sol', names: [] }) as Parsed;
const hex = (s: string) => Uint8Array.from(s.match(/../g)!, (h) => parseInt(h, 16));
const summary = (r: Parsed, key: string) => r.summary.find(([k]) => k === key)?.[1];
/** The values table, as [where, type, what it holds]. */
const rows = (r: Parsed) => (r.preview?.kind === 'table' ? r.preview.rows.map((x) => [x.cells.path, x.cells.type, x.cells.value]) : []);
const covered = (r: Parsed) => r.fields.reduce((n, f) => n + f.length, 0);
/** Each byte in exactly one field without children, and each field inside its parent: what the Structure view needs. Deflate's codes share bytes, and their own tests check them. */
function marked(r: Parsed, length: number) {
    const hits = new Uint8Array(length);
    const outside: string[] = [];
    const walk = (list: Field[], parent: Field | null) => {
        for (const f of list) {
            if (parent && (f.offset < parent.offset || f.offset + f.length > parent.offset + parent.length)) outside.push(f.name);
            if (f.children?.length && !/^Block \d/.test(f.children[0].name)) walk(f.children, f);
            else for (let i = f.offset; i < f.offset + f.length; i++) hits[i]++;
        }
    };
    walk(r.fields, null);
    return { unmarked: hits.filter((h) => h === 0).length, twice: hits.filter((h) => h > 1).length, outside };
}
/** A field by its names from the top, a variable by its own name: "player", "x", "Value". */
function at(r: Parsed, ...names: string[]): Field {
    let list = r.fields;
    let found: Field | undefined;
    for (const [i, n] of names.entries()) {
        found = list.find((f) => f.name === n || (i === 0 && f.name.endsWith(` “${n}”`)));
        if (!found) throw new Error(`No field ${names.join(' › ')}`);
        list = found.children ?? [];
    }
    return found!;
}
/** A field's name, value and the specification's names for both. */
const named = (f: Field) => [f.name, f.value, f.term, f.raw];
/** One AMF0 variable named v. */
const one0 = (value: number[]) => sharedObject('t', 0, [['v', value]]);
const one3 = (value: number[]) => sharedObject('t', 3, [['v', value]]);

// Written by Flash Player 11.4 itself (its debug projector), from .minerva's test movies (tools/flash in .minerva).
/** ActionScript 2: references numbered with the data as #0; a 4-byte UTF-8 emoji in a value and a name. */
const FLASH_AS2 =
    '00bf000000f25443534f00040000000000086173322d616d663000000000000566697273740200086120737472696e67000005636f756e7400401400000000000000000673686172656403000176003ff00000000000000003746167020006736861726564000009000004636f70790700010000046c69737408000000020001300700010001310200017800000900000473656c660300046e616d650200046c6f6f7000026d65070003000009000005656d6f6a69020021536176656420f09f988020617420f09f8fb020e28094206c6576656c20f09d849e00000ae5908de5898df09f988002000e6b6579207769746820656d6f6a6900';
/** ActionScript 3 writing AMF0: references numbered from 0, dates counted; a date saved 5 hours west of UTC. */
const FLASH_AS3 =
    '00bf000000925443534f00040000000000096173332d6461746573000000000004636f707903000374616702000673686172656400000900000473656c660300026d6507000100046e616d650200046c6f6f700000090000047768656e0b0000000000000000012c000003646f630f000000053c61202f3e00000673686172656407000000000566697273740200086120737472696e6700';

describe('Flash shared objects', () => {
    it('reads what Flash Player 11 wrote from ActionScript 2: references as it numbers them, and 4-byte UTF-8', () => {
        const data = hex(FLASH_AS2);
        expect(detect(data, 'as2-amf0.sol').id).toBe('sol');
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Flash shared object (.sol)');
        expect(r.summary).toEqual([
            ['Name', 'as2-amf0'],
            ['Values in', 'AMF0 (ActionScript 1 and 2, or 3 using AMF0)'],
            ['References', 'numbered as ActionScript 2 numbers them'],
            ['Variables', '8'],
            ['Values', '14'],
        ]);
        expect(rows(r)).toEqual([
            ['first', 'String', 'a string'],
            ['count', 'Number', '5'],
            ['shared', 'Object', '2 members'],
            ['shared.v', 'Number', '1'],
            ['shared.tag', 'String', 'shared'],
            ['copy', 'Object', 'the same as shared'],
            ['list', 'Associative array', '2 members'],
            ['list[0]', 'Object', 'the same as shared'],
            ['list[1]', 'String', 'x'],
            ['self', 'Object', '2 members'],
            ['self.name', 'String', 'loop'],
            ['self.me', 'Object', 'the same as self'],
            ['emoji', 'String', 'Saved 😀 at 🏰 — level 𝄞'],
            ['["名前😀"]', 'String', 'key with emoji'],
        ]);
        expect(covered(r)).toBe(data.length);
    });

    it('reads what Flash Player 11 wrote from ActionScript 3 in AMF0: references numbered from 0, dates counted', () => {
        const r = parse(hex(FLASH_AS3));
        expect(r.warnings).toEqual([]);
        expect(summary(r, 'References')).toBe('numbered as ActionScript 3 numbers them');
        expect(rows(r).filter(([, , v]) => v.startsWith('the same'))).toEqual([
            ['self.me', 'Object', 'the same as self'],
            ['shared', 'Object', 'the same as copy'],
        ]);
        // The date's time zone, as Flash Player writes it: 300 minutes west of UTC.
        const when = at(r, 'when');
        expect(when.children!.map((f) => [f.name, f.value])).toEqual([
            ['Name', 'when'],
            ['Type', 'Date'],
            ['Time', '1970-01-01 00:00:00 UTC'],
            ['Time zone', 'UTC−05:00'],
            ['End', '0'],
        ]);
    });

    it('reads an ActionScript 2 save: every AMF0 type, every byte, and a reference only ActionScript 2’s numbering fits', async () => {
        const data = as2SharedObject();
        const inspected = await inspect(data, { name: 'save-as2.sol', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([]);
        expect(summary(r, 'References')).toBe('numbered as ActionScript 2 numbers them');
        expect(rows(r)).toContainEqual(['map[2]', 'String', 'c']);
        expect(rows(r)).toContainEqual(['map.extra', 'Null', 'null']);
        expect(rows(r)).toContainEqual(['hero', 'Object (Hero)', '1 member']);
        expect(rows(r)).toContainEqual(['again', 'Object', 'the same as player']);
        expect(rows(r)).toContainEqual(['saved', 'Date', '1997-04-23 14:02:10 UTC']);
        expect(covered(r)).toBe(data.length);
        expect(r.end).toBe(data.length);
        // A variable's bytes: its name, its type, its parts and members, and the byte 0 after it.
        const player = at(r, 'player');
        expect(player.children!.map((f) => f.name)).toEqual(['Name', 'Type', 'x', 'me', 'End', 'End']);
        expect(player.children!.reduce((n, f) => n + f.length, 0)).toBe(player.length);
    });

    it('reads an ActionScript 3 save: every AMF3 type, classes and strings by reference, and the byte array under Contents', async () => {
        const data = as3SharedObject();
        const inspected = await inspect(data, { name: 'save-as3.sol', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual([
            ['Name', 'chimera-as3'],
            ['Values in', 'AMF3 (ActionScript 3)'],
            ['Variables', '15'],
            ['Values', '37'],
            ['Byte arrays', '1, under Contents'],
        ]);
        for (const row of [
            ['enemy', 'Object (com.example.Player)', '3 members'],
            ['enemy.title', 'String', 'Brute'],
            ['inventory.gold', 'Integer', '50'],
            ['ids[1]', 'Integer', '4000000000'],
            ['scores[1]', 'Integer', '-1'],
            ['party[1]', 'Object (com.example.Player)', 'the same as enemy'],
            ['flags["a"]', 'Boolean', 'true'],
            ['flags[key 2]', 'Integer', '1'],
            ['layout', 'XML', '<level id="1"/>'],
        ])
            expect(rows(r)).toContainEqual(row);
        expect(r.entries!.map((e) => [e.name, e.label, new TextDecoder().decode(e.data)])).toEqual([['notes.bin', 'notes', 'Notes kept in a byte array.\n']]);
        expect(covered(r)).toBe(data.length);
        // The second object's class, by its description's number.
        const enemy = at(r, 'enemy');
        expect(enemy.children!.find((f) => f.name === 'Class')!.value).toBe('com.example.Player (description #0)');
    });

    it('reads AMF3’s integers of every length, and their sign', () => {
        for (const n of [0, 127, 128, 16383, 16384, 2097151, 2097152, 0x0fffffff, -1, -268435456]) expect(rows(parse(one3(amf3.integer(n))))).toEqual([['v', 'Integer', String(n)]]);
    });

    it('reads Flex’s collections, which write their own data as one value', () => {
        const collection = amf3.object({ name: 'flex.messaging.io.ArrayCollection', members: [], dynamic: false }, [amf3.array([amf3.integer(1), amf3.integer(2)])]);
        // Externalizable: the class's flag 4, with no members.
        collection[1] = 0x07;
        const r = parse(one3(collection));
        expect(r.warnings).toEqual([]);
        expect(rows(r)).toEqual([
            ['v', 'Object (flex.messaging.io.ArrayCollection)', '1 member'],
            ['v.source', 'Array', '2 elements'],
            ['v.source[0]', 'Integer', '1'],
            ['v.source[1]', 'Integer', '2'],
        ]);
    });

    it('reads the path a shared object was saved under, in a tag after it', () => {
        const path = Array.from(new TextEncoder().encode('/example.com/game.swf/save.sol'));
        const data = sharedObject('save', 0, [['v', amf0.number(1)]], [0x00, 0xff, 0, 0, 0, path.length + 2, 0, path.length, ...path]);
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(summary(r, 'Saved under')).toBe('/example.com/game.swf/save.sol');
        expect(r.end).toBe(data.length);
        expect(covered(r)).toBe(data.length);
    });

    it('says the bytes of a NaN that isn’t the usual one, as they can hold something', () => {
        expect(rows(parse(one0([0x00, 0x7f, 0xf8, 0, 0, 0, 0, 0, 0])))).toEqual([['v', 'Number', 'NaN']]);
        expect(rows(parse(one0([0x00, 0x7f, 0xf8, 0, 0, 0x43, 0x48, 0x49, 0x4d])))).toEqual([['v', 'Number', 'NaN (its bytes: 7F F8 00 00 43 48 49 4D)']]);
    });

    it('refuses what isn’t a shared object', () => {
        const data = one0(amf0.number(1));
        data[6] = 0x58;
        expect(detect(data, null).id).not.toBe('sol');
        expect(() => parse(data)).toThrow('This isn’t a Flash shared object: it doesn’t start with a tag of type 2 (00 BF) and “TCSO”.');
    });

    it('says when the header and what follows disagree', () => {
        const short = one0(amf0.number(1)).slice(0, -3);
        const r = parse(short);
        expect(r.warnings).toEqual([
            'Its header says it’s 36 bytes, but the file is 33 bytes: it’s been cut short.',
            'It ends partway through the variable “v”: it’s been cut short, and only the variables before it are shown.',
        ]);
        expect(r.fields.find((f) => f.name === 'Not read')).toMatchObject({ offset: 23, length: 10 });
        const reserved = one0(amf0.number(1));
        reserved[11] = 3;
        expect(parse(reserved).warnings).toEqual(['The 6 bytes after “TCSO” are 00 03 00 00 00 00, not the 00 04 00 00 00 00 Flash Player writes.']);
        const version = one0(amf0.number(1));
        version[22] = 2;
        expect(parse(version).warnings).toEqual(['It says its values are in AMF version 2; there are only 0 and 3, so they aren’t read.']);
        const trailer = one0(amf0.number(1));
        trailer[trailer.length - 1] = 7;
        expect(parse(trailer).warnings).toEqual(['1 of its variables end in a byte other than the 0 that ends each (the first, “v”).']);
    });

    it('says when a reference points at nothing, however references are numbered', () => {
        const r = parse(sharedObject('t', 0, [['v', amf0.object([['a', amf0.reference(9)]])]]));
        expect(r.warnings).toEqual(['1 of its references points at nothing, however they’re numbered: they’re shown as undefined, as Flash Player reads them. The file may be damaged.']);
        expect(rows(r)).toContainEqual(['v.a', 'Undefined', 'a reference to #9, which is nothing']);
        expect(parse(one3(amf3.string(5))).warnings).toEqual([
            '1 of its references points at nothing, however they’re numbered: they’re shown as undefined, as Flash Player reads them. The file may be damaged.',
        ]);
    });

    it('stops where what follows can’t be found, and says why', () => {
        const stop = (data: Uint8Array) => parse(data).warnings;
        expect(stop(one0([0x13]))).toEqual(['At v there’s type 0x13, which isn’t an AMF0 type: what’s from there on isn’t read.']);
        expect(stop(one0([0x04]))).toEqual(['At v there’s type 0x04, which AMF0 reserves (Movie clip (reserved)) and nothing writes: what’s from there on isn’t read.']);
        expect(stop(one3([0x12]))).toEqual(['At v there’s type 0x12, which isn’t an AMF3 type: what’s from there on isn’t read.']);
        const external = amf3.object({ name: 'com.example.Secret', members: [], dynamic: false }, [amf3.integer(1)]);
        external[1] = 0x07;
        expect(stop(one3(external))).toEqual([
            'At v there’s an object of class com.example.Secret, which writes its own data in a layout only that class knows: it, and anything after it, can’t be read.',
        ]);
        expect(stop(one3([0x0a, 0x05]))).toEqual([
            'At v there’s an object whose class is the description #1, which hasn’t been read: what it holds can’t be found, nor anything after it.',
            '1 of its references points at nothing, however they’re numbered: they’re shown as undefined, as Flash Player reads them. The file may be damaged.',
        ]);
        expect(stop(one0([0x0a, 0x7f, 0xff, 0xff, 0xff]))).toEqual([
            'v says it holds 2,147,483,647, but only 1 bytes are left: the file’s been cut short, or the count is wrong. What’s from there on isn’t read.',
        ]);
        // Arrays in arrays, deeper than any real file.
        const deep = [...Array(250).fill([0x0a, 0, 0, 0, 1]).flat(), 0x05];
        expect(stop(one0(deep))).toEqual([`Its values are nested more than 200 deep, at v${'[0]'.repeat(201)}: what’s from there on isn’t read.`]);
    });

    it('says when an object’s end isn’t written as it should be, and when text isn’t UTF-8', () => {
        // A member with an empty name: the end belongs there, with 0x09.
        expect(parse(one0([0x03, 0, 0, 0x05])).warnings).toEqual(['v ends with an empty name and the marker 0x05, where an empty name and 0x09 belong.']);
        expect(parse(one0([0x02, 0, 2, 0xc3, 0x28])).warnings).toEqual([
            '1 of its strings aren’t valid UTF-8 (the first at byte 29): Flash Player writes UTF-8, so they’re shown with the bytes that don’t fit replaced.',
        ]);
    });

    describe('compressed byte arrays', () => {
        const text = new TextEncoder().encode('Hello, byte array!');
        // A stored deflate block: BFINAL 1, BTYPE 00, then LEN and NLEN, then the bytes.
        const stored = [1, text.length, 0, ~text.length & 0xff, 0xff, ...text];
        const adler = (d: Uint8Array) => {
            let a = 1;
            let b = 0;
            for (const x of d) {
                a = (a + x) % 65521;
                b = (b + a) % 65521;
            }
            return [b >> 8, b & 0xff, a >> 8, a & 0xff];
        };
        const zlib = [0x78, 0x01, ...stored, ...adler(text)];
        // What Flash Player 11 wrote for ByteArray.compress("lzma") of writeUTF("Hello World!"), from .minerva's AS3-Demo.sol.
        const lzma = Array.from('5d000010000e00000000000000000003788ec0a1e5061958186676852a667980'.match(/../g)!, (h) => parseInt(h, 16));
        const save = (arrays: [string, number[]][]) =>
            parse(
                sharedObject(
                    't',
                    3,
                    arrays.map(([name, b]) => [name, amf3.byteArray(b)])
                )
            );

        it('uncompresses zlib, raw deflate and LZMA, told by their bytes, and lists both under Contents', () => {
            const r = save([
                ['z', zlib],
                ['d', stored],
                ['l', lzma],
                ['plain', [...text]],
            ]);
            expect(r.warnings).toEqual([]);
            const hello = new TextDecoder().decode(text);
            expect(r.entries!.map((e) => [e.name, e.meta?.Data, e.size])).toEqual([
                ['z.bin', 'As saved, compressed with zlib', zlib.length],
                ['z.uncompressed.bin', 'Uncompressed, from zlib', text.length],
                ['d.bin', 'As saved, compressed with raw deflate', stored.length],
                ['d.uncompressed.bin', 'Uncompressed, from raw deflate', text.length],
                ['l.bin', 'As saved, compressed with LZMA', 32],
                ['l.uncompressed.bin', 'Uncompressed, from LZMA', 14],
                ['plain.bin', 'As saved', text.length],
            ]);
            expect(new TextDecoder().decode(r.entries![1].data)).toBe(hello);
            expect(new TextDecoder().decode(r.entries![3].data)).toBe(hello);
            expect(new TextDecoder().decode(r.entries![5].data)).toBe('\0\x0cHello World!');
            expect(r.summary).toContainEqual(['Byte arrays', '4 (3 compressed, each also uncompressed), under Contents']);
            expect(at(r, 'z').value).toBe(`${zlib.length} bytes, compressed with zlib: ${text.length} bytes uncompressed`);
        });

        it('marks the compression’s parts in the array’s bytes', () => {
            const r = save([
                ['z', zlib],
                ['l', lzma],
            ]);
            expect(at(r, 'z', 'Bytes').children!.map((f) => [f.name, f.term, f.length])).toEqual([
                ['Method and window', 'CMF', 1],
                ['Flags', 'FLG', 1],
                ['Compressed data', 'compressed data', stored.length],
                ['Adler-32', 'ADLER32', 4],
            ]);
            expect(at(r, 'z', 'Bytes', 'Method and window').value).toBe('deflate, a 32 KB window');
            expect(at(r, 'l', 'Bytes').children!.map((f) => [f.name, f.value])).toEqual([
                ['Properties', 'lc 3, lp 0, pb 2'],
                ['Dictionary size', '1,048,576 bytes'],
                ['Uncompressed size', '14 bytes'],
                ['Compressed data', '19 bytes, 14 bytes decompressed'],
            ]);
            expect(
                marked(
                    r,
                    sharedObject('t', 3, [
                        ['z', amf3.byteArray(zlib)],
                        ['l', amf3.byteArray(lzma)],
                    ]).length
                )
            ).toEqual({ unmarked: 0, twice: 0, outside: [] });
        });

        it('leaves as saved what only starts like compressed data: a zlib stream whose Adler-32 is wrong, or LZMA cut short', () => {
            const wrong = zlib.slice();
            wrong[wrong.length - 1] ^= 1;
            const r = save([
                ['z', wrong],
                ['l', lzma.slice(0, 25)],
            ]);
            expect(r.warnings).toEqual([]);
            expect(r.entries!.map((e) => e.meta?.Data)).toEqual(['As saved', 'As saved']);
        });

        it('says so when an array would uncompress to more than the app allows', () => {
            // The LZMA header says 2⁴⁰ bytes.
            const big = lzma.slice();
            big.splice(5, 8, 0, 0, 0, 0, 0, 1, 0, 0);
            const r = save([['l', big]]);
            expect(r.warnings).toEqual(['The byte array at l is shown only as saved, not uncompressed: the LZMA data would be 1,099,511,627,776 bytes, more than the 536,870,912 the app allows.']);
            expect(r.entries!.map((e) => e.meta?.Data)).toEqual(['As saved']);
        });
    });

    describe('its structure', () => {
        it('marks every byte once, each inside what it’s part of', () => {
            for (const data of [hex(FLASH_AS2), hex(FLASH_AS3), as2SharedObject(), as3SharedObject()]) expect(marked(parse(data), data.length)).toEqual({ unmarked: 0, twice: 0, outside: [] });
        });

        it('names the header’s parts, the tag’s as the SWF specification does', () => {
            const r = parse(as3SharedObject());
            expect(at(r, 'Header').children!.map(named)).toEqual([
                ['Tag', 'type 2, a shared object; its length follows', 'TagCodeAndLength', '0x00BF'],
                ['Length', '392 bytes', 'Length', '392'],
                ['Signature', 'TCSO', undefined, undefined],
                ['Reserved', '00 04 00 00 00 00', undefined, undefined],
                ['Name length', '11 bytes', undefined, '11'],
                ['Name', 'chimera-as3', undefined, undefined],
                ['AMF version', 'AMF3', undefined, '3'],
            ]);
        });

        it('breaks an AMF0 value into its marker and parts, as the AMF 0 specification names them', () => {
            const r = parse(as2SharedObject());
            expect(at(r, 'player').children!.map((f) => [f.name, f.term])).toEqual([
                ['Name', 'UTF-8'],
                ['Type', 'object-marker'],
                ['x', 'object-property'],
                ['me', 'object-property'],
                ['End', 'object-end-type'],
                ['End', undefined],
            ]);
            expect(at(r, 'player', 'Name').children!.map(named)).toEqual([
                ['Length', '6 bytes', 'U16', '6'],
                ['Text', 'player', 'UTF8-char', undefined],
            ]);
            expect(named(at(r, 'player', 'x', 'Value'))).toEqual(['Value', '1.5', 'DOUBLE', undefined]);
            expect(named(at(r, 'player', 'me', 'Type'))).toEqual(['Type', 'Reference', 'reference-marker', '0x07']);
            // The reference says what it points at, and how references are counted in this file.
            const ref = at(r, 'player', 'me', 'Reference');
            expect(named(ref)).toEqual(['Reference', '#1: player', 'U16', '1']);
            expect(ref.note).toContain('counting the shared object’s own data as 0');
            expect(at(r, 'player', 'me').note).toBe('The same object as player, by reference: not a copy of it, but it.');
            // An object's end: an empty name and the marker 0x09.
            expect(at(r, 'player').children![4].children!.map(named)).toEqual([
                ['Name', 'none: the empty string', 'UTF-8-empty', '0'],
                ['End marker', 'Object end', 'object-end-marker', '0x09'],
            ]);
            const when = at(parse(hex(FLASH_AS3)), 'when');
            expect(when.children!.slice(2, 4).map(named)).toEqual([
                ['Time', '1970-01-01 00:00:00 UTC', 'DOUBLE', '0'],
                ['Time zone', 'UTC−05:00', 'time-zone', '300'],
            ]);
        });

        it('says what each AMF3 U29 holds: a length, a reference, a class described here or already', () => {
            const r = parse(as3SharedObject());
            expect(at(r, 'player', 'Type').term).toBe('object-marker');
            const traits = at(r, 'player', 'Class');
            expect(named(traits)).toEqual(['Class', 'described here; dynamic, 2 sealed members', 'U29O-traits', '0x2B']);
            expect(traits.note).toContain('The next bit, 0, says it doesn’t write its own data; the next, 1, that it is dynamic');
            expect(named(at(r, 'player', 'Class name'))).toEqual(['Class name', 'com.example.Player', 'class-name', undefined]);
            expect(at(r, 'player', 'Sealed member names').children!.map((f) => f.value)).toEqual(['name', 'health']);
            expect(named(at(r, 'player', 'Class name', 'Length'))).toEqual(['Length', '18 bytes', 'U29S-value', '0x25']);
            // The second object of the class, by its description's number; a member's name already read, by the string's.
            expect(named(at(r, 'enemy', 'Class'))).toEqual(['Class', 'com.example.Player (description #0)', 'U29O-traits-ref', '0x01']);
            expect(named(at(r, 'enemy', 'title', 'Name'))).toEqual(['Name', 'string #7: “title”', 'U29S-ref', '0x0E']);
            expect(named(at(r, 'enemy', 'End of dynamic members'))).toEqual(['End of dynamic members', 'the empty string', 'UTF-8-empty', '0x01']);
            expect(named(at(r, 'party', '[1]', 'Reference'))).toEqual(['Reference', '#1: enemy', 'U29O-ref', '0x02']);
            expect(named(at(r, 'scores', '[0]'))).toEqual(['[0]', '3', 'U32', undefined]);
            expect(named(at(r, 'level', 'Value'))).toEqual(['Value', '12', 'U29', '0x0C']);
        });

        it('names each value by its production in the specifications’ grammars, and a member by the name and value together', () => {
            // A variable isn't in either specification: it's the .sol file's, so it has no term. It's named by its type (an object by
            // its class) and its name, so its name isn't taken for one.
            const as2 = parse(as2SharedObject());
            expect(as2.fields.slice(1).map((f) => [f.name, f.term])).toEqual([
                ['String “name”', undefined],
                ['Number “level”', undefined],
                ['Boolean “alive”', undefined],
                ['Object “player”', undefined],
                ['Array “items”', undefined],
                ['Associative array “map”', undefined],
                ['Date “saved”', undefined],
                ['XML document “layout”', undefined],
                ['Hero “hero”', undefined],
                ['Object “again”', undefined],
                ['Undefined “nothing”', undefined],
            ]);
            const terms = (r: Parsed, ...names: string[]) =>
                at(r, ...names)
                    .children!.filter((f) => f.term?.endsWith('-type') || f.term === 'object-property' || /-member|assoc-|entry-/.test(f.term ?? ''))
                    .map((f) => [f.name, f.term]);
            expect(terms(as2, 'items')).toEqual([
                ['[0]', 'string-type'],
                ['[1]', 'string-type'],
            ]);
            expect(terms(as2, 'map')).toEqual([
                ['0', 'object-property'],
                ['2', 'object-property'],
                ['extra', 'object-property'],
                ['End', 'object-end-type'],
            ]);
            expect(terms(as2, 'hero')).toEqual([
                ['hp', 'object-property'],
                ['End', 'object-end-type'],
            ]);
            const as3 = parse(as3SharedObject());
            // Sealed members are values alone (their names are in the class's description); dynamic ones, a name and a value.
            expect(terms(as3, 'player')).toEqual([
                ['name', 'string-type'],
                ['health', 'integer-type'],
                ['title', 'dynamic-member'],
            ]);
            expect(terms(as3, 'inventory')).toEqual([
                ['gold', 'assoc-value'],
                ['[0]', 'string-type'],
                ['[1]', 'string-type'],
            ]);
            expect(terms(as3, 'flags')).toEqual([
                ['key 1', 'entry-key'],
                ['value 1', 'entry-value'],
                ['key 2', 'entry-key'],
                ['value 2', 'entry-value'],
            ]);
            expect(terms(as3, 'party')).toEqual([
                ['[0]', 'object-type'],
                ['[1]', 'object-type'],
            ]);
        });

        it('says what an object’s traits, a vector’s base type and a dictionary’s keys are, beside the value', () => {
            const r = parse(as3SharedObject());
            expect(at(r, 'player').facts).toEqual([
                ['Class', 'com.example.Player'],
                ['Class described', 'here'],
                ['Dynamic', 'yes: it can have members its class doesn’t name'],
                ['Externalizable', 'no'],
                ['Sealed members', '2: “name”, “health”'],
                ['Dynamic members', '1: “title”'],
            ]);
            // The second object of the class refers to the description the first wrote.
            expect(at(r, 'enemy').facts![1]).toEqual(['Class described', 'earlier, as description #0']);
            expect(at(r, 'party').facts).toEqual([
                ['Base type', 'com.example.Player'],
                ['Fixed length', 'no'],
                ['Elements', '2'],
            ]);
            // A reference says what it's the same as, and what that is.
            expect(at(r, 'party', '[1]').facts!.slice(0, 2)).toEqual([
                ['The same as', 'enemy'],
                ['Class', 'com.example.Player'],
            ]);
            expect(at(r, 'flags').facts).toEqual([
                ['Entries', '2'],
                ['Weak keys', 'no'],
            ]);
            expect(at(r, 'inventory').facts).toEqual([
                ['Numbered elements', '2: the dense part, from [0] with no gaps'],
                ['Named elements', '1: “gold”'],
            ]);
            const as2 = parse(as2SharedObject());
            expect(at(as2, 'hero').facts).toEqual([
                ['Class', 'Hero'],
                ['Members', '1: “hp”'],
            ]);
            expect(at(as2, 'map').facts).toEqual([
                ['Length', '3'],
                ['Members', '3: “0”, “2”, “extra”'],
            ]);
            expect(at(as2, 'saved').facts![1]).toEqual(['Time zone', '300 minutes west of UTC']);
        });

        it('says what each type is as its own specification does: an AMF3 integer isn’t an AMF0 number', () => {
            const r = parse(as3SharedObject());
            expect(at(r, 'level').note).toContain('A 29-bit signed integer, from −268,435,456 to 268,435,455.');
            expect(at(r, 'score').note).toContain('An 8-byte IEEE-754 double: ActionScript’s Number');
            expect(at(parse(as2SharedObject()), 'level').note).toContain('AMF0 has no integer type, so whole numbers are written this way too.');
        });

        it('marks the bytes of values past those broken down, in a file with more than are', () => {
            const data = one3(amf3.array(Array.from({ length: 20_000 }, () => amf3.integer(1))));
            const r = parse(data);
            expect(r.warnings).toEqual([]);
            expect(marked(r, data.length)).toEqual({ unmarked: 0, twice: 0, outside: [] });
            expect(at(r, 'v', 'Not broken down').note).toBe('More of it, not shown part by part: a file this big has more values than are broken down here.');
        });
    });
});
