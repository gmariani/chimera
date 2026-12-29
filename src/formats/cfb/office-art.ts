import { bytesLabel, hex } from '../../core/bytes';
import { type BitPart, type Budget, FieldReader, h, n, notBrokenDown, plural } from '../../core/field-reader';
import { inflate } from '../../core/inflate';
import type { Field } from '../../core/types';

/**
 * Office drawings ("Escher"): the shapes and pictures in Word's, Excel's and PowerPoint's files up to 2003. They're
 * records inside records: 8 bytes that say what each is and how long, then other records (when the low 4 bits are 15) or
 * its own data. The document has one container for all its drawings, with the pictures in it (or where they are); each
 * page or sheet has another, of shapes, each with its number, its kind, a list of properties, and where it goes.
 *
 * See [MS-ODRAW], "Office Drawing Binary File Format"
 * (https://learn.microsoft.com/openspecs/office_file_formats/ms-odraw).
 */

/** How deep containers are followed: groups can hold groups. */
const DEEPEST = 24;

const CONTAINERS: Record<number, [term: string, name: string, note: string]> = {
    0xf000: ['OfficeArtDggContainer', 'All the drawings', 'What the document’s drawings share: the numbers given to shapes, the pictures, and the usual look of a new shape.'],
    0xf001: ['OfficeArtBStoreContainer', 'Pictures', 'The pictures the drawings use, each kept once. Shapes name one by its place here, counting from 1.'],
    0xf002: ['OfficeArtDgContainer', 'One drawing', 'The shapes of one page, sheet or story.'],
    0xf003: ['OfficeArtSpgrContainer', 'Group of shapes', 'Shapes that go together. The first stands for the group itself; the outermost group holds the whole drawing.'],
    0xf004: ['OfficeArtSpContainer', 'Shape', 'One shape: what kind it is, how it looks, and where it goes.'],
    0xf005: ['OfficeArtSolverContainer', 'Rules', 'Rules that tie shapes together, such as a connector that follows the shapes at its ends.'],
    0xf118: ['OfficeArtFRITContainer', 'Regroupings', 'Which groups shapes were in before they were ungrouped.'],
};

const ATOMS: Record<number, [term: string, name: string, note: string]> = {
    0xf006: ['OfficeArtFDGGBlock', 'Shape numbers', 'How many shapes and drawings the document has, and which numbers each drawing gives its shapes.'],
    0xf007: ['OfficeArtFBSE', 'Picture entry', 'One picture: its format, a fingerprint, its size, and how many shapes use it. The picture itself follows, or is elsewhere.'],
    0xf008: ['OfficeArtFDG', 'Drawing’s shapes', 'How many shapes the drawing has, and the last number given to one.'],
    0xf009: ['OfficeArtFSPGR', 'Group’s coordinates', 'The rectangle that the positions of a group’s shapes are measured in.'],
    0xf00a: ['OfficeArtFSP', 'Shape’s kind', 'The shape’s number, what kind of shape it is, and its place among the others.'],
    0xf00b: ['OfficeArtFOPT', 'Properties', 'How the shape looks, as a list of properties: only those that aren’t as usual.'],
    0xf00d: ['OfficeArtClientTextbox', 'Text box', 'Where the shape’s text is, as the program keeps it.'],
    0xf00f: ['OfficeArtChildAnchor', 'Place in its group', 'Where the shape is, in its group’s coordinates.'],
    0xf010: ['OfficeArtClientAnchor', 'Place', 'Where the shape goes, as the program keeps it.'],
    0xf011: ['OfficeArtClientData', 'Program’s data', 'What the program keeps about the shape. In Excel, the object it belongs to is the record after this.'],
    0xf012: ['OfficeArtFConnectorRule', 'Connector', 'The shapes a connector joins, and where on them.'],
    0xf014: ['OfficeArtFArcRule', 'Arc', 'An arc that’s kept an arc.'],
    0xf017: ['OfficeArtFCalloutRule', 'Callout', 'A callout that’s kept pointing at the same place.'],
    0xf01a: ['OfficeArtBlipEMF', 'Picture (EMF)', 'A picture as an Enhanced Metafile: drawing commands, usually compressed.'],
    0xf01b: ['OfficeArtBlipWMF', 'Picture (WMF)', 'A picture as a Windows Metafile: drawing commands, usually compressed.'],
    0xf01c: ['OfficeArtBlipPICT', 'Picture (PICT)', 'A picture as a Macintosh PICT: drawing commands, usually compressed.'],
    0xf01d: ['OfficeArtBlipJPEG', 'Picture (JPEG)', 'A picture as a whole JPEG file.'],
    0xf01e: ['OfficeArtBlipPNG', 'Picture (PNG)', 'A picture as a whole PNG file.'],
    0xf01f: ['OfficeArtBlipDIB', 'Picture (DIB)', 'A picture as a Windows bitmap, without the file header a .bmp starts with.'],
    0xf029: ['OfficeArtBlipTIFF', 'Picture (TIFF)', 'A picture as a whole TIFF file.'],
    0xf02a: ['OfficeArtBlipJPEG', 'Picture (JPEG)', 'A picture as a whole JPEG file, in CMYK or YCCK colors.'],
    0xf119: ['OfficeArtFDGSL', 'Selection', 'Which shapes were selected.'],
    0xf11a: ['OfficeArtColorMRUContainer', 'Colors used lately', 'The colors picked most recently.'],
    0xf11d: ['OfficeArtFPSPL', 'Former place', 'Where a shape was before it was deleted.'],
    0xf11e: ['OfficeArtSplitMenuColorContainer', 'Toolbar colors', 'The colors last used for fills, lines, shadows and 3D, on the drawing toolbar.'],
    0xf121: ['OfficeArtSecondaryFOPT', 'More properties', 'More of the shape’s properties.'],
    0xf122: ['OfficeArtTertiaryFOPT', 'More properties', 'More of the shape’s properties, that later versions of Office added.'],
};

const PICTURE_TYPES: Record<number, string> = { 0: 'Error', 1: 'Unknown', 2: 'EMF', 3: 'WMF', 4: 'PICT', 5: 'JPEG', 6: 'PNG', 7: 'DIB', 0x11: 'TIFF', 0x12: 'JPEG (CMYK)' };

/** The kinds of shape people meet; [MS-ODRAW] 2.4.24 lists all 202. */
// prettier-ignore
const SHAPES: Record<number, string> = {
    0: 'Freeform or group', 1: 'Rectangle', 2: 'Rounded rectangle', 3: 'Ellipse', 4: 'Diamond', 5: 'Triangle', 6: 'Right triangle', 7: 'Parallelogram', 8: 'Trapezoid', 9: 'Hexagon', 10: 'Octagon',
    11: 'Plus', 12: 'Star', 13: 'Arrow', 15: 'Pentagon arrow', 16: 'Cube', 19: 'Arc', 20: 'Line', 22: 'Cylinder', 23: 'Ring', 32: 'Straight connector', 33: 'Bent connector', 34: 'Bent connector',
    38: 'Curved connector', 61: 'Rectangular callout', 62: 'Rounded callout', 63: 'Oval callout', 65: 'Folded corner', 66: 'Left arrow', 67: 'Down arrow', 68: 'Up arrow', 69: 'Left-right arrow',
    74: 'Heart', 75: 'Picture', 87: 'Left brace', 88: 'Right brace', 96: 'Smiley face', 106: 'Cloud callout', 136: 'WordArt', 201: 'Control', 202: 'Text box',
};

/** The properties shapes usually have, by number: the specification's name, a plain one, and what kind of value it is. */
type Kind = 'color' | 'emu' | 'fixed' | 'text' | 'yes' | 'number' | 'picture';
const PROPERTIES: Record<number, [term: string, name: string, kind: Kind]> = {
    0x004: ['rotation', 'Turned by (degrees)', 'fixed'],
    0x07f: ['Protection Boolean Properties', 'Locks', 'yes'],
    0x080: ['lTxid', 'Text’s number', 'number'],
    0x081: ['dxTextLeft', 'Space left of the text', 'emu'],
    0x082: ['dyTextTop', 'Space above the text', 'emu'],
    0x083: ['dxTextRight', 'Space right of the text', 'emu'],
    0x084: ['dyTextBottom', 'Space below the text', 'emu'],
    0x085: ['WrapText', 'Text wrapping', 'number'],
    0x087: ['anchorText', 'Text’s place, top to bottom', 'number'],
    0x088: ['txflTextFlow', 'Text direction', 'number'],
    0x08a: ['hspNext', 'Next linked text box', 'number'],
    0x08b: ['txdir', 'Reading order', 'number'],
    0x0bf: ['Text Boolean Properties', 'Text switches', 'yes'],
    0x0c0: ['gtextUNICODE', 'WordArt text', 'text'],
    0x0c3: ['gtextSize', 'WordArt size (points)', 'fixed'],
    0x0c5: ['gtextFont', 'WordArt font', 'text'],
    0x0ff: ['Geometry Text Boolean Properties', 'WordArt switches', 'yes'],
    0x100: ['cropFromTop', 'Cropped from the top (share)', 'fixed'],
    0x101: ['cropFromBottom', 'Cropped from the bottom (share)', 'fixed'],
    0x102: ['cropFromLeft', 'Cropped from the left (share)', 'fixed'],
    0x103: ['cropFromRight', 'Cropped from the right (share)', 'fixed'],
    0x104: ['pib', 'Picture', 'picture'],
    0x105: ['pibName', 'Picture’s file or name', 'text'],
    0x106: ['pibFlags', 'How the picture is kept', 'number'],
    0x107: ['pictureTransparent', 'Picture’s see-through color', 'color'],
    0x108: ['pictureContrast', 'Picture contrast', 'fixed'],
    0x109: ['pictureBrightness', 'Picture brightness', 'number'],
    0x10a: ['pictureGamma', 'Picture gamma', 'fixed'],
    0x10b: ['pictureId', 'Picture’s number', 'number'],
    0x13f: ['Blip Boolean Properties', 'Picture switches', 'yes'],
    0x140: ['geoLeft', 'Path’s left edge', 'number'],
    0x141: ['geoTop', 'Path’s top edge', 'number'],
    0x142: ['geoRight', 'Path’s right edge', 'number'],
    0x143: ['geoBottom', 'Path’s bottom edge', 'number'],
    0x144: ['shapePath', 'Path’s kind', 'number'],
    0x145: ['pVertices', 'Path’s points', 'number'],
    0x146: ['pSegmentInfo', 'Path’s pieces', 'number'],
    0x147: ['adjustValue', 'Adjustment 1', 'number'],
    0x148: ['adjust2Value', 'Adjustment 2', 'number'],
    0x17f: ['Geometry Boolean Properties', 'Path switches', 'yes'],
    0x180: ['fillType', 'Fill’s kind', 'number'],
    0x181: ['fillColor', 'Fill color', 'color'],
    0x182: ['fillOpacity', 'Fill opacity (share)', 'fixed'],
    0x183: ['fillBackColor', 'Fill’s second color', 'color'],
    0x184: ['fillBackOpacity', 'Second color’s opacity (share)', 'fixed'],
    0x186: ['fillBlip', 'Fill’s picture', 'picture'],
    0x187: ['fillBlipName', 'Fill picture’s name', 'text'],
    0x18b: ['fillAngle', 'Gradient’s angle (degrees)', 'fixed'],
    0x18c: ['fillFocus', 'Gradient’s middle (percent)', 'number'],
    0x1bf: ['Fill Style Boolean Properties', 'Fill switches', 'yes'],
    0x1c0: ['lineColor', 'Line color', 'color'],
    0x1c1: ['lineOpacity', 'Line opacity (share)', 'fixed'],
    0x1c2: ['lineBackColor', 'Line’s second color', 'color'],
    0x1c4: ['lineType', 'Line’s fill', 'number'],
    0x1c5: ['lineFillBlip', 'Picture filling the line', 'picture'],
    0x1cb: ['lineWidth', 'Line width', 'emu'],
    0x1cd: ['lineStyle', 'Line’s kind', 'number'],
    0x1ce: ['lineDashing', 'Line’s dashes', 'number'],
    0x1d0: ['lineStartArrowhead', 'Arrowhead at the start', 'number'],
    0x1d1: ['lineEndArrowhead', 'Arrowhead at the end', 'number'],
    0x1d6: ['lineJoinStyle', 'Corners', 'number'],
    0x1d7: ['lineEndCapStyle', 'Line ends', 'number'],
    0x1ff: ['Line Style Boolean Properties', 'Line switches', 'yes'],
    0x200: ['shadowType', 'Shadow’s kind', 'number'],
    0x201: ['shadowColor', 'Shadow color', 'color'],
    0x204: ['shadowOpacity', 'Shadow opacity (share)', 'fixed'],
    0x205: ['shadowOffsetX', 'Shadow’s distance, across', 'emu'],
    0x206: ['shadowOffsetY', 'Shadow’s distance, down', 'emu'],
    0x23f: ['Shadow Style Boolean Properties', 'Shadow switches', 'yes'],
    0x27f: ['Perspective Style Boolean Properties', 'Perspective switches', 'yes'],
    0x2bf: ['3D-Object Boolean Properties', '3D switches', 'yes'],
    0x2ff: ['3D-Style Boolean Properties', '3D style switches', 'yes'],
    0x301: ['hspMaster', 'Master shape', 'number'],
    0x303: ['cxstyle', 'Connector’s kind', 'number'],
    0x304: ['bWMode', 'In black and white', 'number'],
    0x33f: ['Shape Boolean Properties', 'Shape switches', 'yes'],
    0x37f: ['Callout Boolean Properties', 'Callout switches', 'yes'],
    0x380: ['wzName', 'Name', 'text'],
    0x381: ['wzDescription', 'Description', 'text'],
    0x382: ['pihlShape', 'Link', 'number'],
    0x383: ['pWrapPolygonVertices', 'Outline that text wraps around', 'number'],
    0x384: ['dxWrapDistLeft', 'Space to the text at its left', 'emu'],
    0x385: ['dyWrapDistTop', 'Space to the text above', 'emu'],
    0x386: ['dxWrapDistRight', 'Space to the text at its right', 'emu'],
    0x387: ['dyWrapDistBottom', 'Space to the text below', 'emu'],
    0x38d: ['wzTooltip', 'Tooltip', 'text'],
    0x38f: ['posh', 'Place across', 'number'],
    0x390: ['posrelh', 'Place across is measured from', 'number'],
    0x391: ['posv', 'Place down', 'number'],
    0x392: ['posrelv', 'Place down is measured from', 'number'],
    0x3a9: ['metroBlob', 'Shape as Office 2007 keeps it', 'number'],
    0x3bf: ['Group Shape Boolean Properties', 'Group switches', 'yes'],
    0x53f: ['Diagram Boolean Properties', 'Diagram switches', 'yes'],
    0x7c0: ['pctHoriz', 'Width (tenths of a percent)', 'number'],
    0x7c1: ['pctVert', 'Height (tenths of a percent)', 'number'],
    0x7c2: ['pctHorizPos', 'Place across (tenths of a percent)', 'number'],
    0x7c3: ['pctVertPos', 'Place down (tenths of a percent)', 'number'],
    0x7c4: ['sizerelh', 'Width is relative to', 'number'],
    0x7c5: ['sizerelv', 'Height is relative to', 'number'],
};

const FSP_FLAGS: BitPart[] = [
    [0, 1, 'Group', 'fGroup', 'It stands for a group of shapes.'],
    [1, 1, 'In a group', 'fChild', 'It’s inside a group.'],
    [2, 1, 'Outermost', 'fPatriarch', 'It’s the outermost group, the drawing itself.'],
    [3, 1, 'Deleted', 'fDeleted', 'It was deleted.'],
    [4, 1, 'Embedded object', 'fOleShape', 'It shows an OLE object: data of another program.'],
    [5, 1, 'Has a master', 'fHaveMaster', 'It takes what it doesn’t say itself from another shape.'],
    [6, 1, 'Flipped left to right', 'fFlipH', 'It’s mirrored, left to right.'],
    [7, 1, 'Flipped top to bottom', 'fFlipV', 'It’s mirrored, top to bottom.'],
    [8, 1, 'Connector', 'fConnector', 'It’s a line that joins shapes.'],
    [9, 1, 'Has a place', 'fHaveAnchor', 'It says where it goes.'],
    [10, 1, 'Background', 'fBackground', 'It’s the page’s background.'],
    [11, 1, 'Has a kind', 'fHaveSpt', 'The record’s own number says what kind of shape it is.'],
];

/** A picture a drawing holds, and where its bytes are in the data read. */
export interface ArtPicture {
    ext: 'emf' | 'wmf' | 'pict' | 'jpg' | 'png' | 'dib' | 'tif';
    from: number;
    to: number;
    /** Its size once unpacked, when it's compressed with zlib. */
    packed?: number;
}

/** A picture's own bytes: metafiles are compressed with zlib. Null when they can't be unpacked. */
export function unpackPicture(bytes: Uint8Array, p: ArtPicture): Uint8Array | null {
    const data = bytes.subarray(p.from, p.to);
    if (p.packed === undefined) return data;
    try {
        return inflate(data, p.packed, 1 << 26);
    } catch {
        return null;
    }
}

const EMU_PER_INCH = 914_400;
const inches = (v: number) => `${(v / EMU_PER_INCH).toLocaleString('en-US', { maximumFractionDigits: 3 })} in`;
/** An OfficeArtCOLORREF: a color, or where to get one. */
function artColor(v: number): string {
    const value = v & 0xffffff;
    const css = `#${hex(((v & 0xff) << 16) | (v & 0xff00) | ((v >>> 16) & 0xff), 6).toLowerCase()}`;
    if (v & 0x10000000) return `System color ${h(value, 4)}`;
    if (v & 0x08000000) return `Color ${value & 0xffff} of the scheme`;
    if (v & 0x01000000) return `Color ${value & 0xffff} of the palette`;
    return css;
}

/** A picture a drawing keeps elsewhere: in Word, in the WordDocument stream; in PowerPoint, in the Pictures stream. */
export interface DelayedPicture {
    at: number;
    size: number;
}

/** What reads the records whose contents are the program's own: a shape's place, its text, its data. Returns what it says. */
export type ArtClient = (r: FieldReader, type: 0xf00d | 0xf010 | 0xf011, end: number) => string | undefined;
const CLIENT = new Set([0xf00d, 0xf010, 0xf011]);

/** Reads the drawing records in `data` from `from` to `to`. */
export function readOfficeArt(data: Uint8Array, from: number, to: number, budget: Budget, shift = 0, pictures: ArtPicture[] = [], delayed: DelayedPicture[] = [], client?: ArtClient): Field[] {
    return records(new FieldReader(data, from, shift), to, budget, Object.assign(pictures, { delayed, client }), 0);
}

type Found = ArtPicture[] & { delayed?: DelayedPicture[]; client?: ArtClient };

/** Whether a drawing record starts at `at`: its number is in the drawings' range. */
export const isOfficeArt = (data: Uint8Array, at: number) => at + 8 <= data.length && data[at + 3] === 0xf0 && data[at + 2] < 0x2b;

function records(r: FieldReader, to: number, budget: Budget, pictures: Found, depth: number): Field[] {
    const outer = r.fields;
    r.fields = [];
    while (r.at + 8 <= to) {
        if (!budget.open) {
            r.push(notBrokenDown(r.at + r.shift, to - r.at, bytesLabel(to - r.at)));
            r.at = to;
            break;
        }
        const type = r.u16At(r.at + 2);
        const size = r.u32At(r.at + 4);
        const container = (r.u16At(r.at) & 15) === 15;
        const known = CONTAINERS[type] ?? ATOMS[type];
        const start = r.at;
        const end = Math.min(to, start + 8 + size);
        const f = r.group(
            known?.[1] ?? `Record ${h(type, 4)}`,
            known?.[0],
            () => {
                header(r, type);
                if (pictures.client && CLIENT.has(type)) {
                    const says = pictures.client(r, type as 0xf00d, end);
                    if (r.at < end) r.bytes('The rest', undefined, end - r.at, 'More of the record than this app reads.');
                    return says;
                }
                // A container's records may go on in the program's next record: what's here is read.
                if (container && known && depth < DEEPEST && type !== 0xf11a && type !== 0xf11e) {
                    const inside = records(r, end, budget, pictures, depth + 1);
                    for (const c of inside) r.push(c);
                    return plural(inside.length, 'part');
                }
                const says = atom(r, type, end, budget, pictures, depth);
                if (r.at < end) r.bytes(known ? 'The rest' : 'Contents', undefined, end - r.at, known ? 'More of the record than this app reads.' : 'A record this app doesn’t know.');
                return says;
            },
            known?.[2] ?? 'A record this app doesn’t know.'
        );
        // What a container holds was counted as it was read, and so was what the program's own reader made.
        const counted = pictures.client && CLIENT.has(type) ? f?.children?.slice(0, 3) : f?.children?.filter((c) => !c.term?.startsWith('OfficeArt'));
        if (f) budget.take({ ...f, children: counted });
        r.at = Math.max(end, start + 8);
    }
    if (r.at < to) r.bytes('Left over', undefined, to - r.at, 'Too short to be a drawing record.');
    const made = r.fields;
    r.fields = outer;
    return made;
}

function header(r: FieldReader, type: number): void {
    r.bits(
        'Version and instance',
        'rh.recVer, rh.recInstance',
        2,
        [
            [0, 4, 'Version', 'recVer', '15 for a record that holds other records; otherwise, its layout’s version.'],
            [4, 12, 'Instance', 'recInstance', 'What this one is, or how many things it holds: that depends on the kind of record.'],
        ],
        'Two numbers in one: how the record is laid out, and something about it that depends on its kind.',
        (v) => `${v & 15}, ${n(v >>> 4)}`
    );
    r.u16('Record type', 'rh.recType', { note: 'What the record is. Drawing records are numbered from 0xF000.', show: () => h(type, 4) });
    r.u32('Size', 'rh.recLen', { note: 'How many bytes of the record follow these 8.', show: bytesLabel });
}

function atom(r: FieldReader, type: number, end: number, budget: Budget, pictures: Found, depth: number): string | undefined {
    const instance = r.u16At(r.at - 8) >>> 4;
    const room = () => end - r.at;
    switch (type) {
        case 0xf006: {
            if (room() < 16) return undefined;
            r.u32('Highest shape number', 'spidMax', { note: 'No shape’s number is higher.' });
            const clusters = r.u32('Blocks of numbers, plus 1', 'cidcl', { note: 'Shape numbers are given out in blocks of 1,024, each for one drawing.' });
            const shapes = r.u32('Shapes', 'cspSaved', { note: 'How many shapes all the drawings have.' });
            r.u32('Drawings', 'cdgSaved', { note: 'How many drawings there are.' });
            for (let i = 1; i < clusters && room() >= 8; i++) {
                if (i > 200) {
                    r.bytes('More blocks', 'Rgidcl', Math.min(room(), (clusters - i) * 8), 'More blocks of shape numbers, too many to list.');
                    break;
                }
                r.group(
                    `Block ${i}`,
                    'OfficeArtIDCL',
                    () => {
                        const d = r.u32('Drawing', 'dgid', { note: 'The drawing that gives its shapes numbers from this block.' });
                        const used = r.u32('Numbers used', 'cspidCur', { note: 'How many of the block’s 1,024 numbers are taken.' });
                        return `Drawing ${n(d)}: ${n(used)} used`;
                    },
                    'A block of 1,024 shape numbers, and the drawing that uses them.'
                );
            }
            return plural(shapes, 'shape');
        }
        case 0xf007: {
            if (room() < 36) return undefined;
            const kind = r.pick('Format on Windows', 'btWin32', 1, PICTURE_TYPES, 'What format the picture is in.');
            r.pick('Format on the Mac', 'btMacOS', 1, PICTURE_TYPES, 'What format it’s in for a Mac: the same, or PICT.');
            r.bytes('Fingerprint', 'rgbUid', 16, 'An MD4 hash of the picture, so the same one isn’t kept twice.');
            r.u16('Tag', 'tag', { note: 'A number for the program’s own use: 0xFF for a picture kept in the file.', hex: true });
            const size = r.u32('Picture’s size', 'size', { note: 'How many bytes the picture’s record takes.', show: bytesLabel });
            const uses = r.u32('Used by', 'cRef', { note: 'How many shapes use it. 0 leaves an empty place in the list.', show: (v) => plural(v, 'shape') });
            const delay = r.u32('Place', 'foDelay', {
                note: 'Where the picture is when it isn’t here: in Word, in the WordDocument stream; in PowerPoint, in the Pictures stream. 0xFFFFFFFF when there’s none.',
                show: (v) => (v === 0xffffffff ? 'None' : n(v)),
            });
            r.u8('Unused', 'unused1', { note: 'Ignored.' });
            const name = r.u8('Name’s size', 'cbName', { note: 'How many bytes the picture’s name takes; 0 for none.', show: bytesLabel });
            r.u8('Unused', 'unused2', { note: 'Ignored.' });
            r.u8('Unused', 'unused3', { note: 'Ignored.' });
            if (name && name <= room()) r.utf16('Name', 'nameData', name >> 1, 'The picture’s name.');
            if (room() >= 8 && depth < DEEPEST) for (const f of records(r, end, budget, pictures, depth + 1)) r.push(f);
            else if (delay !== 0xffffffff && size && uses) pictures.delayed?.push({ at: delay, size });
            return size || uses ? `${PICTURE_TYPES[kind] ?? 'Unknown'}, ${bytesLabel(size)}` : 'An empty place';
        }
        case 0xf008: {
            if (room() < 8) return undefined;
            const shapes = r.u32('Shapes', 'csp', { note: 'How many shapes this drawing has.' });
            r.u32('Last shape number', 'spidCur', { note: 'The last number given to one of its shapes.' });
            return `Drawing ${n(instance)}: ${plural(shapes, 'shape')}`;
        }
        case 0xf009:
        case 0xf00f:
            if (room() < 16) return undefined;
            return rectangle(r, ['xLeft', 'yTop', 'xRight', 'yBottom']);
        case 0xf00a: {
            if (room() < 8) return undefined;
            const id = r.u32('Shape number', 'spid', { note: 'The shape’s own number in the document.' });
            const v = r.bits('What it is', 'fGroup to fHaveSpt', 4, FSP_FLAGS, 'What kind of thing the shape is, and how it’s flipped.');
            return `${v & 4 ? 'The drawing itself' : v & 1 ? 'Group' : (SHAPES[instance] ?? `Shape type ${n(instance)}`)}, number ${n(id)}`;
        }
        case 0xf00b:
        case 0xf121:
        case 0xf122:
            return properties(r, end, instance, budget);
        case 0xf01a:
        case 0xf01b:
        case 0xf01c:
        case 0xf01d:
        case 0xf01e:
        case 0xf01f:
        case 0xf029:
        case 0xf02a:
            return picture(r, type, instance, end, pictures);
        case 0xf11a:
        case 0xf11e:
            for (let i = 1; room() >= 4 && i <= 16; i++)
                r.u32(type === 0xf11e ? (['Fill color', 'Line color', 'Shadow color', '3D color'][i - 1] ?? `Color ${i}`) : `Color ${i}`, type === 0xf11e ? `smca[${i - 1}]` : `rgmsocr[${i - 1}]`, {
                    note: type === 0xf11e ? 'The color new shapes get.' : 'A color used lately, offered first when picking one.',
                    show: artColor,
                });
            return undefined;
        case 0xf010:
            if (room() === 18) return cellAnchor(r);
            if (room() === 4) r.i32('Place', 'clientAnchor', { note: 'In Word: where the shape is in the document’s list of shapes, or a mark that it goes in the text.' });
            return undefined;
        case 0xf012:
            if (room() < 24) return undefined;
            r.u32('Rule', 'ruid', { note: 'The rule’s own number.' });
            r.u32('First shape', 'spidA', { note: 'The number of the shape the connector starts at.' });
            r.u32('Second shape', 'spidB', { note: 'The number of the shape it ends at.' });
            r.u32('Connector', 'spidC', { note: 'The number of the shape that is the connector.' });
            r.i32('Place on the first', 'cptiA', { note: 'Which of the first shape’s connection points it’s at, from 0; -1 for none.' });
            r.i32('Place on the second', 'cptiB', { note: 'Which of the second shape’s connection points it’s at, from 0; -1 for none.' });
            return undefined;
        case 0xf014:
        case 0xf017:
            if (room() < 8) return undefined;
            r.u32('Rule', 'ruid', { note: 'The rule’s own number.' });
            r.u32('Shape', 'spid', { note: 'The number of the shape the rule is for.' });
            return undefined;
        case 0xf118:
            for (let i = 1; i <= instance && room() >= 4 && i <= 1000; i++)
                r.group(
                    `Regrouping ${n(i)}`,
                    'OfficeArtFRIT',
                    () => {
                        const id = r.u16('New number', 'fridNew', { note: 'The last number given to the group.' });
                        const old = r.u16('Old number', 'fridOld', { note: 'The number the group had before; 0 for none.' });
                        return old ? `${n(id)}, before ${n(old)}` : n(id);
                    },
                    'A group that was ungrouped, by the numbers it had.'
                );
            return plural(instance, 'regrouping');
        case 0xf00d:
            if (room() === 4)
                r.u32('Text', 'clienttextbox', {
                    note: 'Which of the document’s text boxes has its text: the box, from 1, in the high half, and its place in a chain of linked ones in the low.',
                    hex: true,
                });
            return undefined;
        case 0xf011:
            if (room() === 4) r.u32('Data', 'clientdata', { note: 'Whether the shape’s place is in the document’s list of shapes.', hex: true });
            return undefined;
    }
    return undefined;
}

function rectangle(r: FieldReader, terms: string[]): string {
    const names = ['Left', 'Top', 'Right', 'Bottom'];
    const v = names.map((name, i) => r.i32(name, terms[i], { note: i & 1 ? 'From the top, in the group’s own units.' : 'From the left, in the group’s own units.' }));
    return `${n(v[0])}, ${n(v[1])} to ${n(v[2])}, ${n(v[3])}`;
}

/** Excel's place for a shape: the cells its corners are in, and how far into them. */
function cellAnchor(r: FieldReader): string {
    r.bits(
        'When cells change',
        'fMove, fSize',
        2,
        [
            [0, 1, 'Stays where it is', 'fMove', 'It isn’t moved with the cells under it.'],
            [1, 1, 'Keeps its size', 'fSize', 'It isn’t resized with the cells under it.'],
        ],
        'What happens to the shape when the cells under it move or change size.'
    );
    const corner = (side: string, col: string, dx: string, row: string, dy: string) => {
        const c = r.u16(`${side}: column`, col, { note: 'The column this corner is in.', show: columnName });
        r.u16(`${side}: into the column`, dx, { note: 'How far into it, in 1,024ths of its width.' });
        const w = r.u16(`${side}: row`, row, { note: 'The row this corner is in.', show: (v) => n(v + 1) });
        r.u16(`${side}: into the row`, dy, { note: 'How far into it, in 256ths of its height.' });
        return `${columnName(c)}${w + 1}`;
    };
    const from = corner('Top left', 'colL', 'dxL', 'rwT', 'dyT');
    return `${from} to ${corner('Bottom right', 'colR', 'dxR', 'rwB', 'dyB')}`;
}

/** A column by its letters: 0 is A, 26 AA. */
export function columnName(i: number): string {
    let s = '';
    for (let c = i + 1; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
    return s;
}

/** A list of properties: 6 bytes each, then the data of those too big for their 4. */
/** The properties whose data is a list (IMsoArray): points, formulas, colors along a gradient, dashes, wrapping outlines. */
const LISTS = new Set([0x145, 0x146, 0x151, 0x152, 0x155, 0x156, 0x157, 0x197, 0x1cf, 0x1d9, 0x383]);

/** A property's list. Office leaves the 6 bytes that say how long it is out of the size it gives for some. */
function list(r: FieldReader, end: number, name: string, term: string, size: number): void {
    const each = r.u16At(r.at + 4) === 0xfff0 ? 4 : r.u16At(r.at + 4);
    const items = r.u16At(r.at) * each;
    const stop = items === size && r.at + size + 6 <= end ? r.at + size + 6 : r.at + size;
    r.group(
        name,
        term,
        () => {
            const count = r.u16('Items', 'nElems', { note: 'How many items the list has.' });
            r.u16('Room for', 'nElemsAlloc', { note: 'How many items the program had made room for.' });
            r.u16('Item’s size', 'cbElem', { note: 'How many bytes each item takes. 0xFFF0 stands for 4, each half the size it was made from.', show: (v) => bytesLabel(v === 0xfff0 ? 4 : v) });
            if (r.at < stop) r.bytes('Items', 'data', stop - r.at, 'The items, one after another.');
            return plural(count, 'item');
        },
        'The property’s data, a list: too long to fit in its place in the list of properties.'
    );
}

function properties(r: FieldReader, end: number, count: number, budget: Budget): string {
    const own = budget.list();
    let shown = 0;
    const later: { name: string; term: string; size: number; text: boolean; list: boolean }[] = [];
    for (let i = 0; i < count && r.at + 6 <= end; i++) {
        if (!own.open) {
            r.bytes('More properties', 'fopt', Math.min(end - r.at, (count - i) * 6), 'More of the shape’s properties, too many to list.');
            break;
        }
        const id = r.u16At(r.at);
        const value = r.u32At(r.at + 2);
        const [term, name, kind] = PROPERTIES[id & 0x3fff] ?? [undefined, `Property ${h(id & 0x3fff, 4)}`, 'number'];
        const complex = !!(id & 0x8000);
        const says = complex
            ? bytesLabel(value)
            : id & 0x4000 || kind === 'picture'
              ? value
                  ? `Picture ${n(value)}`
                  : 'None'
              : kind === 'color'
                ? artColor(value)
                : kind === 'emu'
                  ? inches(value | 0)
                  : kind === 'fixed'
                    ? ((value | 0) / 65536).toLocaleString('en-US', { maximumFractionDigits: 4 })
                    : kind === 'yes'
                      ? h(value, 8)
                      : n(value | 0);
        const f = r.group(
            name,
            term,
            () => {
                r.bits(
                    'Property',
                    'opid',
                    2,
                    [
                        [0, 14, 'Number', 'opid', 'Which property it is.', (v) => h(v, 4)],
                        [14, 1, 'Names a picture', 'fBid', 'The value is a picture’s place among the document’s pictures.'],
                        [15, 1, 'Has more data', 'fComplex', 'The value is the size of data after the list.'],
                    ],
                    'Which property it is, and what its value is.',
                    (v) => h(v & 0x3fff, 4)
                );
                r.u32('Value', 'op', {
                    show: () => says,
                    note: complex
                        ? 'How many bytes its data takes, after the list.'
                        : kind === 'yes'
                          ? 'On/off switches: the high 16 bits say which of the low 16 count, the others keep their usual value.'
                          : 'The property’s value.',
                });
                return says;
            },
            complex ? 'One of the shape’s properties: which one, then the size of its data, which is after the list.' : 'One of the shape’s properties: which one, then its value.'
        );
        if (f) own.take(f);
        if (f) budget.take(f);
        shown++;
        if (complex && value) later.push({ name, term: term ? `${term}_complex` : 'complexData', size: value, text: kind === 'text', list: LISTS.has(id & 0x3fff) });
    }
    for (const c of later) {
        if (r.at + c.size > end || c.size > end) break;
        if (c.text) r.utf16(`${c.name}: its text`, c.term, c.size >> 1, 'The property’s text, in UTF-16: too long to fit in its place in the list.');
        else if (c.list && c.size >= 6) list(r, end, `${c.name}: its data`, c.term, c.size);
        else r.bytes(`${c.name}: its data`, c.term, c.size, 'The property’s data: too long to fit in its place in the list.');
        if (c.text && c.size & 1) r.bytes('Padding', undefined, 1);
    }
    return plural(shown, 'property');
}

const TWO_FINGERPRINTS = new Set([0x3d5, 0x217, 0x543, 0x46b, 0x6e3, 0x6e1, 0x7a9, 0x6e5]);
const EXTENSIONS: Record<number, ArtPicture['ext']> = { 0xf01a: 'emf', 0xf01b: 'wmf', 0xf01c: 'pict', 0xf01d: 'jpg', 0xf01e: 'png', 0xf01f: 'dib', 0xf029: 'tif', 0xf02a: 'jpg' };

function picture(r: FieldReader, type: number, instance: number, end: number, pictures: ArtPicture[]): string {
    const metafile = type <= 0xf01c;
    const two = TWO_FINGERPRINTS.has(instance);
    if (end - r.at < (two ? 32 : 16) + (metafile ? 34 : 1)) return 'Cut short';
    r.bytes('Fingerprint', 'rgbUid1', 16, 'An MD4 hash of the picture, unpacked.');
    if (two) r.bytes('Second fingerprint', 'rgbUid2', 16, 'An MD4 hash of the picture it was made from.');
    let packed: number | undefined;
    if (metafile) {
        const size = r.u32('Size unpacked', 'metafileHeader.cbSize', { note: 'How many bytes the metafile is once unpacked.', show: bytesLabel });
        r.group('Bounds', 'metafileHeader.rcBounds', () => rectangle(r, ['left', 'top', 'right', 'bottom']), 'The part of the picture that’s shown.');
        r.i32('Width', 'metafileHeader.ptSize.x', { note: 'How wide to draw it, in EMUs: 914,400 to the inch.', show: inches });
        r.i32('Height', 'metafileHeader.ptSize.y', { note: 'How high to draw it, in EMUs.', show: inches });
        r.u32('Size stored', 'metafileHeader.cbSave', { note: 'How many bytes it takes here.', show: bytesLabel });
        const method = r.pick('Compression', 'metafileHeader.compression', 1, { 0: 'zlib (Deflate)', 0xfe: 'None' }, 'How the metafile is packed.');
        r.u8('Filter', 'metafileHeader.filter', { note: 'Always 0xFE: none.', hex: true });
        if (method === 0) packed = size;
    } else r.u8('Tag', 'tag', { note: 'A number for the program’s own use: 0xFF for a picture kept in the file.', hex: true });
    const from = r.at;
    if (end > from) {
        r.bytes(
            packed === undefined ? 'The picture' : 'The picture, compressed',
            'BLIPFileData',
            end - from,
            'The picture’s own bytes, as it would be in a file. It’s in this file’s entries, to open or save.'
        );
        pictures.push({ ext: EXTENSIONS[type], from, to: end, packed });
    }
    return `${EXTENSIONS[type].toUpperCase()}, ${bytesLabel(end - from)}`;
}
