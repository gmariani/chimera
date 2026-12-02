import { describe, expect, it } from 'vitest';
import type { Parsed } from '../../core/types';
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
        const when = r.fields.find((f) => f.name === 'when')!;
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
        const player = r.fields.find((f) => f.name === 'player')!;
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
        const enemy = r.fields.find((f) => f.name === 'enemy')!;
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
});
