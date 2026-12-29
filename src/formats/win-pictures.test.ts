import { describe, expect, it } from 'vitest';
import { expectTiled, fieldAt, says } from '../testing/fields.test-util';
import { cursorDib, iconDib, resourceFile } from '../testing/samples';
import res from './res';
import { groupFields, imageFields } from './win-pictures';
import { readMessageTable } from './win-resources';
import { controlStyle, dialogStyle } from './win-styles';

const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [...u16(v & 0xffff), ...u16(v >>> 16)];
const styles = (style: number) => dialogStyle(0, style).children!.map((f) => f.term);

describe('Icons and cursors in a program', () => {
    it('reads an icon’s image, and a cursor’s with where it points', () => {
        const icon = Uint8Array.from(iconDib());
        const image = imageFields(icon, 0, icon.length, false)!;
        expectTiled(image.fields, 0, icon.length);
        expect(image.fields.map((f) => f.name)).toEqual(['Bitmap header', 'Color table', 'Pixels', 'Mask']);
        const cursor = Uint8Array.from([...u16(3), ...u16(5), ...cursorDib()]);
        const pointed = imageFields(cursor, 0, cursor.length, true)!;
        expectTiled(pointed.fields, 0, cursor.length);
        expect(says({ ...pointed.fields[0], children: pointed.fields })).toMatchObject({ 'Hot spot x': '3', 'Hot spot y': '5' });
        expect(imageFields(new Uint8Array(20), 0, 20, false)).toBeNull();
    });

    it('reads a group: each image’s size and which resource it is', () => {
        // An icon's 0 stands for 256; a cursor's height counts the mask too.
        const icon = Uint8Array.from([...u16(0), ...u16(1), ...u16(1), 0, 0, 0, 0, ...u16(1), ...u16(32), ...u32(5000), ...u16(7)]);
        const icons = groupFields(icon, 0, icon.length, false)!;
        expectTiled(icons.fields, 0, icon.length);
        expect(says(fieldAt(icons.fields, 'Image 1'))).toMatchObject({ Width: '256 pixels', Height: '256 pixels', 'Bits per pixel': '32', Resource: 'Icon #7' });
        const cursor = Uint8Array.from([...u16(0), ...u16(2), ...u16(9), ...u16(32), ...u16(64), ...u16(1), ...u16(1), ...u32(308), ...u16(2)]);
        const cursors = groupFields(cursor, 0, cursor.length, true)!;
        expect(cursors.value).toBe('1 image'); // It says 9, and has room for one.
        expect(says(fieldAt(cursors.fields, 'Image 1'))).toMatchObject({ Height: '64 pixels: 32 of picture', Resource: 'Cursor #2' });
    });
});

describe('Window styles', () => {
    it('names a dialog’s styles as Windows’ headers do', () => {
        expect(styles(0x90c808c0)).toEqual(['WS_POPUP', 'WS_VISIBLE', 'WS_CAPTION', 'WS_SYSMENU', 'DS_SETFONT', 'DS_MODALFRAME', 'DS_CENTER']);
        expect(styles(0x2400)).toEqual(['DS_CONTROL', 'DS_CONTEXTHELP']);
        // The same two bits are a dialog's buttons and a control's place in the Tab order.
        expect(styles(0x00030000)).toEqual(['WS_MINIMIZEBOX', 'WS_MAXIMIZEBOX']);
        expect(controlStyle(0, 0x00030000, 'Edit').children!.map((f) => f.term)).toEqual(expect.arrayContaining(['WS_GROUP', 'WS_TABSTOP']));
    });
});

describe('Resources’ own fields', () => {
    it('reads each resource’s header in a .res file', () => {
        const data = resourceFile();
        const r = res.parse(data, { name: null, names: [] }) as { fields: Parameters<typeof expectTiled>[0] };
        expectTiled(r.fields, 0, data.length);
        const header = says(fieldAt(r.fields.slice(1), r.fields[1].name, 'Header'));
        expect(Object.keys(header)).toEqual(expect.arrayContaining(['Data’s size', 'Header’s size', 'Type', 'Name', 'Memory flags', 'Language']));
    });

    it('shows messages two blocks share once', () => {
        const message = [...u16(8), ...u16(0), 0x48, 0x69, 0, 0];
        const table = Uint8Array.from([...u32(2), ...u32(1), ...u32(1), ...u32(28), ...u32(2), ...u32(2), ...u32(28), ...message]);
        const r = readMessageTable(table, 0, table.length);
        expectTiled(r.fields, 0, table.length);
        expect(r.problems).toEqual(['A block of a message table (“Message 2”) is where other messages already are, so it’s shown only once.']);
    });
});
