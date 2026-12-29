import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../../core/types';
import { compObj, compoundFile, linkObject, olePicture, oleStream, objectsDocument, packagedFile } from '../../testing/samples';
import { wmfPicture } from '../../testing/metafiles';
import { inspect } from '../inspect';
import cfb from './index';
import { readOleStream } from './ole-fields';

const u16 = (v: number) => [v & 255, (v >>> 8) & 255];
const u32 = (v: number) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24];
const chars = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const wide = (s: string) => chars(s).flatMap(u16);
const bytes = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));
const fromHex = (h: string) => Uint8Array.from(h.replace(/ /g, '').match(/../g)!, (x) => parseInt(x, 16));
const native = (data: ArrayLike<number>) => bytes(u32(data.length), data);
/** A class ID as it's stored. */
const id = (first: number) => [...u32(first), 0, 0, 0, 0, 0xc0, 0, 0, 0, 0, 0, 0, 0x46];

/** Where the fields leave bytes unmarked or mark them twice; the parts of a number's bits share its bytes. */
function gaps(fields: Field[], from: number, to: number, where = ''): string[] {
    const out: string[] = [];
    let at = from;
    for (const f of fields) {
        if (f.offset !== at) out.push(`${where}/${f.name}: at ${f.offset}, expected ${at}`);
        const bits = f.children && f.children.length > 1 && f.children.every((c) => c.offset === f.offset && c.length === f.length);
        if (f.children?.length && !bits) out.push(...gaps(f.children, f.offset, f.offset + f.length, `${where}/${f.name}`));
        at = f.offset + f.length;
    }
    if (at !== to) out.push(`${where}: ends at ${at}, expected ${to}`);
    return out;
}
/** Reads a stream, and checks every byte is marked once. */
function read(name: string, data: Uint8Array, classId = '') {
    const o = readOleStream(name, data, classId)!;
    expect(gaps(o.layout.fields, 0, data.length)).toEqual([]);
    return o;
}
/** The field at `offset` with this term, wherever it is. */
function find(fields: Field[], term: string, offset?: number): Field {
    const all = (fs: Field[]): Field[] => fs.flatMap((f) => [f, ...all(f.children ?? [])]);
    const f = all(fields).find((x) => x.term === term && (offset === undefined || x.offset === offset));
    if (!f) throw new Error(`no ${term}${offset === undefined ? '' : ` at ${offset}`}`);
    return f;
}

/** [MS-OLEDS] 3.2, "OLEStream Structure - Linked Object", byte for byte. */
const LINKED_EXAMPLE = [
    '0100000201000000010000000000000000000000550000000303000000000000c000000000000046010009000000746573742e786c7300ffffadde00000000000000000000000000000000000000001600000010000000030074',
    '006500730074002e0078006c007300650200000303000000000000c000000000000046000018000000453a5c6f6c6564735c657863656c5c746573742e786c7300ffffadde000000000000000000000000000000000200000017',
    '0200002e000000030045003a005c006f006c006500640073005c0065007800630065006c005c0074006500730074002e0078006c007300dd01000005004c0000000114020000000000c00000000000004683000000200800007d',
    '69d031c4afc801d6cbd231c4afc801e05b7ea2c4afc801005800000000000001000000000000000000000000000000db0014001f50e04fd020ea3a6910a2d808002b30309d19002f453a5c000000000000000000000000000000',
    '000000003600310000000000a638ed9e10086f6c65647300220003000400efbe8c38780ea638ed9e140000006f006c00650064007300000014003600310000000000a63808b31008657863656c00220003000400efbe9938b20a',
    'a63808b31400000065007800630065006c00000014004000320000580000a63837b32008746573742e786c730000280003000400efbea63833afa63833af1400000074006500730074002e0078006c0073000000180000005000',
    '00001c000000010000001c00000037000000000000004f0000001b00000003000000e1991e18100000004e657720566f6c756d6500453a5c6f6c6564735c657863656c5c746573742e786c73000060000000030000a058000000',
    '0000000078787878787878787800000000000000b6f55697ab4a6a40b6b184e18dd176eeac14d97d9018dd11bad5000bdbca278eb6f55697ab4a6a40b6b184e18dd176eeac14d97d9018dd11bad5000bdbca278e00000000ffff',
    'ffff2008020000000000c00000000000004600000000fffffffff04e4426c8afc80160b94527c8afc801f04e4426c8afc801',
].join('');

describe('the streams OLE keeps beside an object', () => {
    it('reads [MS-OLEDS]’s example of an embedded object (3.1)', () => {
        const o = read('[1]Ole', fromHex('01000002 00000000 00000000 00000000'));
        expect([o.layout.value, o.problems, o.link]).toEqual(['Embedded', [], undefined]);
    });

    it('reads [MS-OLEDS]’s example of a linked object (3.2), each field where the specification has it', () => {
        const o = read('[1]Ole', fromHex(LINKED_EXAMPLE));
        const at = (term: string, offset: number) => find(o.layout.fields, term, offset).raw;
        expect(at('Version', 0)).toBe('0x02000001');
        expect(at('Flags', 4)).toBe('0x00000001');
        expect(at('LinkUpdateOption', 8)).toBe('1');
        expect(at('ReservedMonikerStreamSize', 0x10)).toBe('0');
        expect(at('RelativeSourceMonikerStreamSize', 0x14)).toBe(String(0x55));
        expect(at('Clsid', 0x18)).toBe('{00000303-0000-0000-C000-000000000046}');
        expect(at('AbsoluteSourceMonikerStreamSize', 0x69)).toBe(String(0x265));
        expect(at('Clsid', 0x6d)).toBe('{00000303-0000-0000-C000-000000000046}');
        expect(at('ClsidIndicator', 0x2ce)).toBe('0xFFFFFFFF');
        expect(at('Clsid', 0x2d2)).toBe('{00020820-0000-0000-C000-000000000046}');
        expect(at('Reserved2', 0x2e6)).toBe('0xFFFFFFFF');
        expect(find(o.layout.fields, 'LocalUpdateTime', 0x2ea)).toMatchObject({ value: '2008-05-06 22:25:55 UTC', raw: '0x01C8AFC826444EF0' });
        expect(at('LocalCheckUpdateTime', 0x2f2)).toBe('0x01C8AFC82745B960');
        expect(at('RemoteUpdateTime', 0x2fa)).toBe('0x01C8AFC826444EF0');
        expect(find(o.layout.fields, 'RelativeSourceMonikerStream').value).toBe('..\\test.xls');
        expect(o.link).toBe('E:\\oleds\\excel\\test.xls');
        expect(o.problems).toEqual([]);
        // The shortcut after the Unicode path, which the .lnk reader opens to the same file.
        expect(o.files.map((f) => [f.name, f.at, f.data.length])).toEqual([['shortcut.lnk', 0xf1, 0x1dd]]);
    });

    it('takes the shortcut out of that link, for its own reader', async () => {
        const [shortcut] = read('[1]Ole', fromHex(LINKED_EXAMPLE)).files;
        const { parsed, format } = await inspect(shortcut.data, { name: 'shortcut.lnk', names: [] });
        expect(format.id).toBe('lnk');
        expect(JSON.stringify(parsed.summary)).toContain('E:\\\\oleds\\\\excel\\\\test.xls');
    });

    it('reads [MS-OLEDS]’s example of a presentation (3.3), and its list’s entry (3.4)', () => {
        // The specification's bytes, but for the picture: 40 bytes of header and 16 of pixels, not 2 MB.
        const dib = bytes(u32(40), u32(2), u32(2), u16(1), u16(24), u32(0), u32(16), Array(16).fill(0), Array(16).fill(255));
        const data = bytes(
            fromHex('ffffffff 08000000 04000000 01000000 ffffffff 02000000 00000000 91740000 a7420000'),
            u32(dib.length),
            dib,
            fromHex('4e414e49 01000000 ffffffff 03000000 00000000 01000000 ffffffff 20000000 95740000 aa420000 16000000 02000000 18000000')
        );
        const o = read('[2]OlePres000', data);
        expect(o.problems).toEqual([]);
        expect([find(o.layout.fields, 'Width').raw, find(o.layout.fields, 'Height').raw]).toEqual([String(0x7491), String(0x42a7)]);
        const entry = find(o.layout.fields, 'TocEntry[0] (TOCENTRY)');
        expect(entry.length).toBe(0x2c);
        expect(entry.value).toBe('Windows metafile (CF_METAFILEPICT)');
        expect(find([entry], 'Tymed')).toMatchObject({ raw: String(0x20), value: 'A metafile handle' });
        // The bitmap gets the 14-byte header of a .bmp file.
        expect(o.files.map((f) => [f.name, f.data.length])).toEqual([['picture.bmp', 14 + dib.length]]);
        expect([...o.files[0].data.subarray(0, 2), o.files[0].data[10]]).toEqual([0x42, 0x4d, 54]);
    });

    it('takes a metafile out with the header a .wmf file has, and shows it on the stream’s own page', async () => {
        const metafile = wmfPicture().subarray(22);
        const data = bytes(u32(0xffffffff), u32(3), u32(4), u32(1), u32(0xffffffff), u32(2), u32(0), u32(7620), u32(5080), u32(metafile.length), metafile);
        const o = read('[2]OlePres000', data);
        expect(o.problems).toEqual([]);
        const [file] = o.files;
        expect([file.name, file.data.length]).toEqual(['picture.wmf', 22 + metafile.length]);
        const { parsed, format } = await inspect(file.data, { name: 'picture.wmf', names: [] });
        expect([format.id, parsed.warnings, parsed.preview?.kind === 'stack' && parsed.preview.items[0].preview.kind]).toEqual(['wmf', [], 'drawing']);
        const whole = compoundFile([{ name: '\u0002OlePres000', data }]);
        const e = (cfb.parse(whole, { name: 'a.doc', names: [] }) as Parsed).entries!.find((x) => x.format === 'ole-stream')!;
        const shown = (await inspect(e.data, { name: e.name, names: [], inside: { name: 'a.doc', data: whole, entry: e.label } }, { hint: e.format, shownName: e.label })).parsed;
        expect(shown.preview?.kind).toBe('drawing');
    });

    it('reads what made an object, and its Unicode names when they’re there', () => {
        const plain = compObj('Paintbrush Picture', 'PBrush', 'PBrush', '{0003000A-0000-0000-C000-000000000046}');
        const o = read('[1]CompObj', plain);
        expect([o.kind, o.layout.value, o.problems]).toEqual(['Paintbrush Picture', 'Paintbrush Picture', []]);
        expect(find(o.layout.fields, 'Header (CompObjHeader)').value).toBe('Paintbrush Picture {0003000A-0000-0000-C000-000000000046}');
        const kind = wide('Картинка\0');
        const unicode = read('[1]CompObj', bytes(plain.subarray(0, plain.length - 12), u32(kind.length), kind, u32(0xffffffff), u32(8), u32(0)));
        expect(unicode.kind).toBe('Картинка');
        expect(find(unicode.layout.fields, 'UnicodeClipboardFormat').value).toBe('Bitmap (CF_DIB)');
    });

    it('takes a Mac’s clipboard format, and PowerPoint’s short ending, as they are', () => {
        const header = compObj('', '', '', '{00020900-0000-0000-C000-000000000046}').subarray(0, 28);
        const mac = read('[1]CompObj', bytes(header, u32(0), u32(0xfffffffe), chars('NB6W')));
        expect(find(mac.layout.fields, 'AnsiClipboardFormat').value).toBe('“NB6W” (Mac)');
        expect(mac.problems).toEqual([]);
        expect(read('[1]CompObj', bytes(header, u32(0), u32(0), u32(0))).problems).toEqual([]);
    });

    it('says when a stream ends before what it should hold', () => {
        const o = read('[1]CompObj', compObj('Paintbrush Picture', '', '', '{0003000A-0000-0000-C000-000000000046}').subarray(0, 40));
        expect(o.problems).toEqual(['It ends early: where “Characters” should be, there are only 8 bytes.']);
        expect(read('[1]Ole', fromHex('01000002')).problems).toEqual(['It ends early: where “Flags” should be, there’s nothing.']);
        expect(read('[3]ObjInfo', Uint8Array.of(0)).problems).toEqual(['It ends early: where “What the object is” should be, there is only 1 byte.']);
    });

    it('says when Windows wouldn’t read an Ole stream', () => {
        expect(read('[1]Ole', bytes(u32(1), Array(16).fill(0))).problems).toEqual(['Its version is 0x00000001, not 0x02000001: Windows doesn’t read it.']);
        expect(read('[1]Ole', bytes(u32(0x02000001), u32(0), u32(0), u32(5), u32(0))).problems).toEqual(['Its reserved field is 0x00000005, not 0: Windows doesn’t read it.']);
        const link = oleStream({ path: 'a.xls', item: 'A' });
        link.set([0, 0, 0, 0], link.length - 24 - 4 - 4 - 16 - 4);
        expect(read('[1]Ole', link).problems).toEqual(['The marker before the class ID it leads to is 0x00000000, not 0xFFFFFFFF: Windows doesn’t read past it.']);
    });

    it('follows a composite moniker: a file, then a part of it', () => {
        const o = read('[1]Ole', oleStream({ path: 'C:\\budget.xls', item: 'Sheet1!R1C1' }));
        expect([o.link, o.problems]).toEqual(['C:\\budget.xls!Sheet1!R1C1', []]);
    });

    it('reads where an object is in its own document, as Excel says it', () => {
        const item = [...id(0x304), ...u32(2), ...chars('!\0'), ...u32(16), ...chars('Sheet1!Object 2\0')];
        const o = read('[1]Ole', bytes(u32(0x02000001), u32(8), u32(0), u32(0), u32(item.length + 4), item));
        expect(find(o.layout.fields, 'ReservedMonikerStream').value).toBe('Sheet1!Object 2');
        expect(o.link).toBeUndefined();
    });

    /** A linked object's stream whose absolute moniker is `moniker`. */
    const linkTo = (moniker: number[], size = moniker.length + 4) => bytes(u32(0x02000001), u32(1), u32(0), u32(0), u32(0), u32(0), u32(size), moniker);
    const URL_CLASS = [0xe0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0, 0xaa, 0, 0x4b, 0xa9, 0x0b];

    it('warns of a link to a web address, and reads the flags after it', () => {
        const url = wide('http://192.0.2.1/a.hta\0');
        const tail = [...fromHex('795881f4 3b1d7f48 af2c825d c4852763'), ...u32(0), ...u32(0x25)];
        const o = read('[1]Ole', linkTo([...URL_CLASS, ...u32(url.length + 24), ...url, ...tail]));
        expect(o.link).toBe('http://192.0.2.1/a.hta');
        expect(o.problems).toHaveLength(1);
        expect(o.problems[0]).toMatch(/^Its object is a link to http:\/\/192\.0\.2\.1\/a\.hta, .*CVE-2017-0199/);
        expect(find(o.layout.fields, 'serialGUID').raw).toBe('{F4815879-1D3B-487F-AF2C-825DC4852763}');
        expect(find(o.layout.fields, 'uriFlags (URICreateFlags)').value).toBe('Can be relative, Paths are files, Put in standard form');
    });

    it('warns of a link to another computer', () => {
        const [o] = [read('[1]Ole', oleStream({ path: '\\\\192.0.2.1\\share\\a.xls', item: 'A' }))];
        expect(o.problems).toEqual([
            'Its object is a link to \\\\192.0.2.1\\share\\a.xls!A, on another computer: following it tells that computer the document was opened, and sends it the reader’s Windows sign-in.',
        ]);
    });

    it('warns of a moniker that runs a script, and stops at one it doesn’t know', () => {
        const script = [0xd3, 0x0b, 0x29, 0x06, 0xaa, 0x48, 0xd2, 0x11, 0x84, 0x32, 0, 0x60, 0x08, 0xc3, 0xfb, 0xfc];
        const o = read('[1]Ole', linkTo([...id(0x309), ...u32(2), ...script, 1, 2, 3, 4, ...id(0x305), ...u32(1)]));
        expect(o.problems).toEqual([
            'It has a script moniker (class ID {06290BD3-48AA-11D2-8432-006008C3FBFC}), which runs code when the link is followed: exploit documents have used it (CVE-2017-8570, CVE-2017-8759).',
        ]);
    });

    it('says when a moniker doesn’t fit its size', () => {
        expect(read('[1]Ole', linkTo([1, 2, 3], 7)).problems).toEqual(['“Leads to” takes 7 bytes, too few for a moniker.']);
        expect(read('[1]Ole', linkTo([...URL_CLASS, ...u32(500), ...wide('ht')])).problems).toEqual(['“Leads to” ends before its “Address” does.']);
        expect(read('[1]Ole', linkTo(id(0x303), 9999)).problems).toEqual(['It ends early: where “Leads to” should be, there are only 16 bytes.']);
        const file = [...id(0x303), ...u16(0), ...u32(2), ...chars('a\0'), ...u16(0xffff), ...u16(1), ...(Array(24).fill(0) as number[])];
        expect(read('[1]Ole', linkTo(file)).problems).toEqual(['A file moniker’s version is 0x0001, not 0xDEAD.']);
    });

    it('ends monikers nested without end', () => {
        let nested = id(0x305);
        for (let i = 0; i < 2000; i++) nested = [...id(0x309), ...u32(0xffffffff), ...nested];
        expect(read('[1]Ole', linkTo(nested)).link).toBeUndefined();
        const many = Array.from({ length: 5000 }, () => [...id(0x305), ...u32(0xffffffff)]).flat();
        expect(read('[1]Ole', linkTo([...id(0x309), ...u32(5000), ...many])).problems).toEqual([]);
    });

    it('takes a packaged file out, with the names newer versions of Windows add in Unicode', () => {
        const pkg = packagedFile('notes.txt', 'C:\\notes.txt', chars('Hello'));
        const names = ['C:\\Temp\\notes.txt', 'nötes.txt', 'C:\\nötes.txt'].flatMap((s) => [...u32(s.length), ...wide(s)]);
        for (const tail of [[], [0, 0], names]) {
            const o = read('[1]Ole10Native', native([...pkg, ...tail]));
            expect([o.layout.value, o.problems]).toEqual(['A packaged file, “notes.txt”', []]);
            expect(o.files.map((f) => [f.name, String.fromCharCode(...f.data)])).toEqual([['notes.txt', 'Hello']]);
            expect(o.layout.fields[1].children!.some((f) => f.value === 'nötes.txt')).toBe(tail === names);
        }
    });

    it('warns of a packaged file Windows runs, whatever its label says', () => {
        const own = read('[1]Ole10Native', native(packagedFile('invoice.exe', 'C:\\invoice.exe', chars('MZ'))));
        expect(own.problems).toEqual(['It’s a packaged file, “invoice.exe” (from C:\\invoice.exe), which Windows runs when its icon in the document is opened. It’s under Contents.']);
        const disguised = read('[1]Ole10Native', native(packagedFile('invoice.pdf', 'C:\\invoice.js', chars('x'))));
        expect(disguised.problems[0]).toContain('“invoice.pdf” (from C:\\invoice.js), which Windows runs as “C:\\invoice.js”');
    });

    it('says when native data is cut short, or isn’t the packaged file its class says', () => {
        const o = read('[1]Ole10Native', bytes(u32(100), chars('BM')));
        expect(o.problems).toEqual(['It says its data takes 100 bytes, but only 2 bytes follow.']);
        expect(read('[1]Ole10Native', native([1, 2, 3]), '{0003000C-0000-0000-C000-000000000046}').problems).toEqual(['Its object is a packaged file, but its data isn’t laid out as one.']);
        const picture = olePicture([1, 2, 3, 4], 1, 1);
        expect(read('[2]OlePres000', picture.subarray(0, picture.length - 1)).problems).toEqual(['It says its picture takes 4 bytes, but only 3 bytes follow.']);
    });

    it('reads Word’s notes about an object', () => {
        expect(read('[3]ObjInfo', bytes(u16(0x0080), u16(3))).layout.value).toBe('Embedded, from before OLE 2');
        const o = read('[3]ObjInfo', bytes(u16(0x0150), u16(20), u16(0x000d)));
        expect(o.layout.value).toBe('A link, shown as an icon');
        expect(o.layout.fields.map((f) => f.value)).toEqual([
            'A link, An icon, Updated by hand',
            'Unicode text',
            'An enhanced metafile here, Asked about enhanced metafiles, Can give an enhanced metafile',
        ]);
    });

    it('leaves other streams, and empty ones, alone', () => {
        expect(readOleStream('[1]Ole10Nativ', Uint8Array.of(1))).toBeNull();
        expect(readOleStream('[2]OlePres0', Uint8Array.of(1))).toBeNull();
        expect(readOleStream('[1]Ole', new Uint8Array(0))).toBeNull();
    });
});

describe('objects in a compound file', () => {
    it('lists what a document’s objects are, what they link to and what they hold', () => {
        const r = cfb.parse(objectsDocument(), { name: 'objects.doc', names: [] }) as Parsed;
        expect(r.warnings).toEqual([]);
        expect(r.summary).toContainEqual(['Embedded objects', '3 (Paintbrush Picture, Package)']);
        expect(r.summary).toContainEqual(['Linked to', 'C:\\Documents\\budget.xls!Sheet1!R1C1:R4C3']);
        const files = r.entries!.filter((e) => /: /.test(e.label));
        expect(files.map((e) => e.label)).toEqual(['ObjectPool/_1001/[1]Ole10Native: object.bmp', 'ObjectPool/_1002/[1]Ole10Native: notes.txt', 'ObjectPool/_1002/[2]OlePres000: picture.bmp']);
        // A packaged file keeps its name; the others say which object they're from.
        expect(files.map((e) => e.name)).toEqual(['ObjectPool/_1001/object.bmp', 'notes.txt', 'ObjectPool/_1002/picture.bmp']);
        // The picture for the package is the same bitmap: one kept as a file, one without a file's header.
        expect(files[2].data).toEqual(files[0].data);
        expect(String.fromCharCode(...objectsDocument().subarray(files[1].offset, files[1].offset + 19))).toBe('A file in an icon.\r');
    });

    it('goes by the class in the directory, names the stream in warnings, and calls a bare object what it says it is', () => {
        const r = cfb.parse(linkObject('http://192.0.2.1/test.hta'), { name: null, names: [] } as never) as Parsed;
        expect(r.summary).toContainEqual(['Linked to', 'http://192.0.2.1/test.hta']);
        expect(r.warnings.filter((w) => w.startsWith('In “[1]Ole”: Its object is a link to http://192.0.2.1/test.hta'))).toHaveLength(1);
        const named = cfb.parse(compoundFile([{ name: '\x01CompObj', data: compObj('Package', '', '', '{0003000C-0000-0000-C000-000000000046}') }]), { name: 'x.bin', names: [] }) as Parsed;
        expect(named.title).toBe('Package (compound file)');
    });
});
