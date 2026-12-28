import { bytesLabel, field } from '../../core/bytes';
import { append } from '../../core/math';
import type { Field } from '../../core/types';
import { adpcmFields, fieldCount, h263Fields, mp3Fields, screenFields, vp6Fields } from '../flv/fields';
import { mpegFrame, PastEnd as BitsPastEnd } from '../mp3/frame';
import type { Flag } from '../pe-fields';
import { looksLikeXml } from '../text';
import { readAbc } from './abc';
import {
    actions,
    blendMode,
    buttonRecords,
    clipActions,
    condActions,
    fillStyles,
    filterList,
    glyphCharacter,
    lineStyles,
    type Movie,
    shape,
    shapeWithStyle,
    soundInfo,
    textRecords,
    zlibField,
} from './records';
import { n, notBrokenDown, PastEnd, pixels, plural, px, type SwfReader, yesNo } from './reader';

/**
 * Every tag of the SWF File Format Specification (version 19), read into fields named as it names them. Each tag's
 * entry: its name, what it is in plain words, what it's for, and the SWF version it came in.
 */
export const TAGS: Record<number, [string, string, string, number]> = {
    0: ['End', 'End', 'The end of the movie’s tags, or a sprite’s.', 1],
    1: ['ShowFrame', 'Show frame', 'Draws the frame: the tags before it, since the last one, make it up.', 1],
    2: ['DefineShape', 'Shape', 'A shape: its fill and line styles, and its outline.', 1],
    3: ['FreeCharacter', 'Free character (undocumented)', 'An early tag, not in the spec.', 1],
    4: ['PlaceObject', 'Place object', 'Puts a character on the stage, at a depth.', 1],
    5: ['RemoveObject', 'Remove object', 'Takes a character off the stage.', 1],
    6: ['DefineBits', 'Bitmap (JPEG)', 'A JPEG picture, whose tables are in the JPEGTables tag.', 1],
    7: ['DefineButton', 'Button', 'A button: what it shows in each state, and the actions it runs when clicked.', 1],
    8: ['JPEGTables', 'JPEG tables', 'The tables every DefineBits picture shares.', 1],
    9: ['SetBackgroundColor', 'Background color', 'The color behind everything on the stage.', 1],
    10: ['DefineFont', 'Font', 'A font’s glyphs, as shapes. Its characters are in a DefineFontInfo tag.', 1],
    11: ['DefineText', 'Text', 'Static text: runs of glyphs from fonts, in colors, at places.', 1],
    12: ['DoAction', 'Actions', 'ActionScript 1 or 2, run when the frame it’s in is shown.', 3],
    13: ['DefineFontInfo', 'Font info', 'A DefineFont font’s name, style, and which character each glyph is.', 1],
    14: ['DefineSound', 'Sound', 'A sound, whole, to play when a StartSound tag says.', 1],
    15: ['StartSound', 'Start sound', 'Plays a sound (or stops it).', 1],
    16: ['StopSound', 'Stop sound (undocumented)', 'An early tag, not in the spec.', 1],
    17: ['DefineButtonSound', 'Button sounds', 'The sounds a button plays as the mouse moves over, presses, and leaves it.', 2],
    18: ['SoundStreamHead', 'Streaming sound header', 'Says how the streaming sound in the SoundStreamBlock tags after it is coded.', 1],
    19: ['SoundStreamBlock', 'Streaming sound block', 'The streaming sound’s part for this frame.', 1],
    20: ['DefineBitsLossless', 'Bitmap (lossless)', 'A picture compressed with zlib, without loss.', 2],
    21: ['DefineBitsJPEG2', 'Bitmap (JPEG 2)', 'A JPEG picture with its own tables; from SWF 8 a PNG or GIF.', 2],
    22: ['DefineShape2', 'Shape 2', 'A shape that may have more than 255 styles.', 2],
    23: ['DefineButtonCxform', 'Button color transform', 'A color change for a DefineButton button.', 2],
    24: ['Protect', 'Protect', 'Asks authoring tools not to import the movie.', 2],
    25: ['PathsArePostscript', 'Paths are PostScript (undocumented)', 'An early tag, not in the spec.', 1],
    26: ['PlaceObject2', 'Place object 2', 'Puts a character on the stage, or changes one there.', 3],
    28: ['RemoveObject2', 'Remove object 2', 'Takes whatever is at a depth off the stage.', 3],
    29: ['SyncFrame', 'Sync frame (undocumented)', 'An early tag, not in the spec.', 1],
    31: ['FreeAll', 'Free all (undocumented)', 'An early tag, not in the spec.', 1],
    32: ['DefineShape3', 'Shape 3', 'A shape with transparent colors.', 3],
    33: ['DefineText2', 'Text 2', 'Static text with transparent colors.', 3],
    34: ['DefineButton2', 'Button 2', 'A button with color transforms, and actions for each change of state.', 3],
    35: ['DefineBitsJPEG3', 'Bitmap (JPEG 3)', 'A JPEG picture with its transparency, compressed apart; from SWF 8 a PNG or GIF.', 3],
    36: ['DefineBitsLossless2', 'Bitmap (lossless 2)', 'A transparent picture compressed with zlib, without loss.', 3],
    37: ['DefineEditText', 'Text field', 'A text field: text that can change, or that people can type in.', 4],
    38: ['DefineVideo', 'Video (undocumented)', 'An early video tag, not in the spec.', 4],
    39: ['DefineSprite', 'Sprite', 'A movie clip: a timeline of its own, with its own tags and frames.', 3],
    40: ['NameCharacter', 'Name character (undocumented)', 'Names a character; written by Flash 4’s authoring tool, not in the spec.', 3],
    41: ['ProductInfo', 'Product info (undocumented)', 'Which Flex compiler made the movie, and when. Not in the spec.', 6],
    42: ['DefineTextFormat', 'Text format (undocumented)', 'Not in the spec.', 1],
    43: ['FrameLabel', 'Frame label', 'Names the frame, so actions can go to it.', 3],
    44: ['DefineBehavior', 'Behavior (undocumented)', 'Not in the spec.', 1],
    45: ['SoundStreamHead2', 'Streaming sound header 2', 'Says how the streaming sound after it is coded, in any of the formats.', 3],
    46: ['DefineMorphShape', 'Morph shape', 'A shape that changes into another: its start and end, with styles for both.', 3],
    47: ['GenerateFrame', 'Generate frame (undocumented)', 'Macromedia Generator’s, not in the spec.', 1],
    48: ['DefineFont2', 'Font 2', 'A font: its glyphs, the character each is, and its layout (advances, bounds, kerning).', 3],
    49: ['GeneratorCommand', 'Generator command (undocumented)', 'Macromedia Generator’s, not in the spec.', 1],
    50: ['DefineCommandObject', 'Command object (undocumented)', 'Macromedia Generator’s, not in the spec.', 1],
    51: ['CharacterSet', 'Character set (undocumented)', 'Macromedia Generator’s, not in the spec.', 1],
    52: ['ExternalFont', 'External font (undocumented)', 'Macromedia Generator’s, not in the spec.', 1],
    53: ['DefineFunction', 'Function (undocumented)', 'Not in the spec.', 1],
    54: ['PlaceFunction', 'Place function (undocumented)', 'Not in the spec.', 1],
    55: ['GeneratorTagObject', 'Generator object (undocumented)', 'Macromedia Generator’s, not in the spec.', 1],
    56: ['ExportAssets', 'Export assets', 'Names characters, so other movies can import them, and ActionScript 2 can make them.', 5],
    57: ['ImportAssets', 'Import assets', 'Brings in characters another movie exports.', 5],
    58: ['EnableDebugger', 'Enable debugger', 'Lets a debugger connect, with a password.', 5],
    59: ['DoInitAction', 'Init actions', 'ActionScript 2 run once, before a sprite is first used.', 6],
    60: ['DefineVideoStream', 'Video stream', 'A video, whose frames are in the VideoFrame tags after it.', 6],
    61: ['VideoFrame', 'Video frame', 'One frame of a video.', 6],
    62: ['DefineFontInfo2', 'Font info 2', 'A DefineFont font’s name, style and language, and which character each glyph is.', 6],
    63: ['DebugID', 'Debug ID (undocumented)', 'Ties the movie to the debug file (SWD) made with it. Not in the spec.', 6],
    64: ['EnableDebugger2', 'Enable debugger 2', 'Lets a debugger connect, with a password.', 6],
    65: ['ScriptLimits', 'Script limits', 'How deep ActionScript may recurse, and how long it may run before Flash Player asks to stop it.', 7],
    66: ['SetTabIndex', 'Tab index', 'Where a character comes in the order the Tab key moves through.', 7],
    69: ['FileAttributes', 'File attributes', 'Which ActionScript the movie uses, and what it may do. The first tag, from SWF 8.', 8],
    70: ['PlaceObject3', 'Place object 3', 'Puts a character on the stage, or changes one there, with filters and blend modes.', 8],
    71: ['ImportAssets2', 'Import assets 2', 'Brings in characters another movie exports.', 8],
    72: ['DoABC (early)', 'ActionScript 3 (early)', 'ActionScript 3 bytecode, as Flash Player 9’s first releases read it.', 9],
    73: ['DefineFontAlignZones', 'Font alignment zones', 'Where each glyph’s strokes are, to fit them to pixels.', 8],
    74: ['CSMTextSettings', 'Text rendering settings', 'How a text’s glyphs are drawn: thickness, sharpness, fitting to pixels.', 8],
    75: ['DefineFont3', 'Font 3', 'A font whose glyphs are drawn at 20 times the size, for smoother small text.', 8],
    76: ['SymbolClass', 'Symbol classes', 'The ActionScript 3 class of each character, and the movie’s main class.', 9],
    77: ['Metadata', 'Metadata', 'XMP metadata, in RDF: who made it, with what, when.', 1],
    78: ['DefineScalingGrid', 'Scaling grid', 'A character’s 9-slice grid: its corners keep their size as it’s stretched.', 8],
    82: ['DoABC', 'ActionScript 3', 'ActionScript 3 bytecode for AVM2: classes, methods, constants.', 9],
    83: ['DefineShape4', 'Shape 4', 'A shape with line styles that can be filled, capped and joined.', 8],
    84: ['DefineMorphShape2', 'Morph shape 2', 'A morph shape with line styles that can be filled, capped and joined.', 8],
    86: ['DefineSceneAndFrameLabelData', 'Scenes and frame labels', 'The scenes the main timeline is split into, and its frames’ labels.', 9],
    87: ['DefineBinaryData', 'Binary data', 'Any file, embedded whole for ActionScript 3 to use.', 9],
    88: ['DefineFontName', 'Font name', 'A font’s full name and copyright.', 9],
    89: ['StartSound2', 'Start sound 2', 'Plays a sound named by its ActionScript 3 class.', 9],
    90: ['DefineBitsJPEG4', 'Bitmap (JPEG 4)', 'A JPEG picture with its transparency and a deblocking filter.', 10],
    91: ['DefineFont4', 'Font 4', 'A whole OpenType font (CFF), for the Text Layout Framework.', 10],
    93: ['EnableTelemetry', 'Enable telemetry', 'Lets Adobe Scout gather how the movie runs.', 19],
    253: ['Obfuscator (Amayeta SWF Encrypt)', 'Obfuscator', 'A tag Amayeta SWF Encrypt adds; not in the spec.', 1],
    255: ['Obfuscator (Amayeta SWF Encrypt 6)', 'Obfuscator', 'A tag Amayeta SWF Encrypt 6 adds; not in the spec.', 1],
    264: ['Obfuscator (ObfuEncryption)', 'Obfuscator', 'A tag ObfuEncryption adds; not in the spec.', 1],
    1002: ['Obfuscator (SWF Protector 3)', 'Obfuscator', 'A tag SWF Protector 3 adds; not in the spec.', 1],
    1022: ['Obfuscator (Amayeta SWF Compress)', 'Obfuscator', 'A tag Amayeta SWF Compress adds; not in the spec.', 1],
};

export const TAG_NAMES: Record<number, string> = Object.fromEntries(Object.entries(TAGS).map(([code, [name]]) => [code, name]));

export const SOUND_FORMATS: Record<number, string> = {
    0: 'Uncompressed, native byte order',
    1: 'ADPCM',
    2: 'MP3',
    3: 'Uncompressed, little-endian',
    4: 'Nellymoser 16 kHz',
    5: 'Nellymoser 8 kHz',
    6: 'Nellymoser',
    11: 'Speex',
};
export const SOUND_RATES = [5512, 11025, 22050, 44100];
const VIDEO_CODECS: Record<number, string> = { 1: 'JPEG', 2: 'Sorenson H.263', 3: 'Screen video', 4: 'On2 VP6', 5: 'On2 VP6 with alpha', 6: 'Screen video 2', 7: 'AVC (H.264)' };
const BITMAP_FORMATS: Record<number, string> = { 3: '8-bit, with a color table', 4: '15-bit color', 5: '24-bit color' };
const LANGUAGES: Record<number, string> = { 0: 'None', 1: 'Latin', 2: 'Japanese', 3: 'Korean', 4: 'Simplified Chinese', 5: 'Traditional Chinese' };

/** A sound's format byte: format (4 bits), rate (2), 16-bit (1), stereo (1). */
export const soundFormat = (b: number) => ({ format: b >> 4, rate: SOUND_RATES[(b >> 2) & 3], bits: b & 2 ? 16 : 8, channels: b & 1 ? 2 : 1 });

/** The four bit fields of a sound's format byte, with the spec's names given a prefix ("Sound", "StreamSound"…). */
function soundFormatBits(
    r: SwfReader,
    prefix: string,
    first: [string, string, string],
    rateNote = 'Its sample rate. Nellymoser and Speex have their own, whatever this says.'
): { format: number; stereo: boolean } {
    const b = r.bits();
    const reserved = first[1] === 'Reserved';
    const format = b.ub(first[0], first[1], 4, first[2], (v) => (reserved ? v : (SOUND_FORMATS[v] ?? `${v}, not a sound format`)));
    b.ub('Rate', `${prefix}Rate`, 2, rateNote, (v) => `${n(SOUND_RATES[v])} Hz`);
    b.ub('Sample size', `${prefix}Size`, 1, 'For uncompressed sound, 8 or 16 bits per sample; compressed sound is always 16.', (v) => (v ? '16 bits' : '8 bits'));
    const stereo = b.ub('Channels', `${prefix}Type`, 1, 'Mono or stereo.', (v) => (v ? 'Stereo' : 'Mono'));
    b.done();
    return { format, stereo: !!stereo };
}

/** Where a field list is cut, past the budget: the first `keep`, then one field for the rest up to `end`. */
function keepFirst(m: Movie, list: Field[], keep: number, end: number, what: string): Field[] {
    if (list.length <= keep) return list;
    const kept = list.slice(0, keep);
    const from = keep ? kept[keep - 1].offset + kept[keep - 1].length : list[0].offset;
    kept.push(notBrokenDown(from, end - from, `${plural(list.length - keep, what)} more`));
    m.budget.left -= fieldCount(kept);
    return kept;
}

/** Sound data, broken down as FLV's is: MP3 frames, ADPCM packets; other formats are left whole. */
function soundData(r: SwfReader, m: Movie, format: number, stereo: boolean, name: string, term: string, note: string): void {
    const from = r.at;
    const to = r.end;
    let kids: Field[] = [];
    let value = bytesLabel(to - from);
    if (!r.quiet && (format === 1 || format === 2)) {
        try {
            if (format === 2) {
                // Only as many frames as the budget allows are broken out: the rest are one field.
                const most = r.budget.allow(30);
                let cut = from;
                for (let i = 0; i < most && cut + 4 <= to; i++) {
                    const f = mpegFrame(r.data, cut);
                    if (!f) break;
                    cut += f.length;
                }
                m.flv.mp3Carry = 0;
                kids = mp3Fields(r.data, from, Math.min(cut, to), m.flv);
                m.budget.left -= fieldCount(kids);
                if (cut < to) kids.push(notBrokenDown(cut, to - cut, bytesLabel(to - cut)));
                const frames = kids.filter((k) => k.term === 'frame').length;
                value = cut < to ? `${bytesLabel(to - from)}, MP3 frames` : plural(frames, 'MP3 frame');
            } else {
                kids = keepFirst(m, adpcmFields(r.data, from, to, stereo), r.budget.allow(6), to, 'packet');
                value = `${bytesLabel(to - from)}, ADPCM`;
            }
        } catch (e) {
            if (!(e instanceof BitsPastEnd)) throw e;
            kids = [];
        }
    }
    r.at = to;
    r.push({ ...field(name, from, to - from, value, note, term), ...(kids.length ? { children: kids } : {}) });
}

const defines = (m: Movie, id: number, tag: string) => {
    if (m.defined.has(id)) m.problems.add('defined-twice', m.where);
    m.defined.set(id, tag);
};

const refers = (m: Movie, id: number) => {
    if (!m.defined.has(id) && !m.imported.has(id)) m.problems.add('character', m.where);
};

const characterId = (r: SwfReader, m: Movie, term: string, tag: string, note = 'The number other tags use for it.') => {
    const id = r.u16('Character ID', term, note, (v) => `#${v}`);
    defines(m, id, tag);
    return id;
};

/** What the bytes of an embedded picture are. */
const pictureKind = (d: Uint8Array) =>
    d[0] === 0xff && d[1] === 0xd8
        ? 'JPEG'
        : d[0] === 0xff && d[1] === 0xd9 && d[2] === 0xff && d[3] === 0xd8
          ? 'JPEG, after an extra end and start (as Flash 5 and earlier wrote them)'
          : d[0] === 0x89 && d[1] === 0x50
            ? 'PNG'
            : d[0] === 0x47 && d[1] === 0x49
              ? 'GIF'
              : 'Not a JPEG, PNG or GIF';

const PLACE_FLAGS: Flag[] = [
    [0x80, 'Has clip actions', 'PlaceFlagHasClipActions', 'Whether clip actions follow (sprites only).'],
    [0x40, 'Has a clip depth', 'PlaceFlagHasClipDepth', 'Whether it masks the layers above it, up to a depth that follows.'],
    [0x20, 'Has a name', 'PlaceFlagHasName', 'Whether a name follows, for ActionScript to find it by.'],
    [0x10, 'Has a ratio', 'PlaceFlagHasRatio', 'Whether how far along a morph it is follows.'],
    [0x08, 'Has a color transform', 'PlaceFlagHasColorTransform', 'Whether a color transform follows.'],
    [0x04, 'Has a matrix', 'PlaceFlagHasMatrix', 'Whether a matrix (place, scale, rotation) follows.'],
    [0x02, 'Has a character', 'PlaceFlagHasCharacter', 'Whether a character ID follows: the character to put there.'],
    [0x01, 'Moves', 'PlaceFlagMove', 'Whether it changes what’s already at the depth, rather than putting something new there.'],
];
const PLACE3_FLAGS: Flag[] = [
    [0x40, 'Opaque background', 'PlaceFlagOpaqueBackground', 'Whether a background color follows, drawn behind it.'],
    [0x20, 'Has visibility', 'PlaceFlagHasVisible', 'Whether whether it’s shown follows.'],
    [0x10, 'Has an image', 'PlaceFlagHasImage', 'Whether it’s a bitmap, made from a class.'],
    [0x08, 'Has a class name', 'PlaceFlagHasClassName', 'Whether the ActionScript 3 class to make it from follows.'],
    [0x04, 'Cache as bitmap', 'PlaceFlagHasCacheAsBitmap', 'Whether it’s drawn once into a bitmap and reused.'],
    [0x02, 'Has a blend mode', 'PlaceFlagHasBlendMode', 'Whether a blend mode follows.'],
    [0x01, 'Has filters', 'PlaceFlagHasFilterList', 'Whether a list of filters follows.'],
];

const FONT2_FLAGS: Flag[] = [
    [0x80, 'Has layout', 'FontFlagsHasLayout', 'Whether its ascent, descent, advances, bounds and kerning follow the glyphs.'],
    [0x40, 'Shift-JIS', 'FontFlagsShiftJIS', 'Whether its codes are Shift-JIS (before SWF 6).'],
    [0x20, 'Small text', 'FontFlagsSmallText', 'Whether it’s drawn for small sizes, fitted to pixels.'],
    [0x10, 'ANSI', 'FontFlagsANSI', 'Whether its codes are ANSI (before SWF 6).'],
    [0x08, 'Wide offsets', 'FontFlagsWideOffsets', 'Whether the glyphs’ offsets are 32-bit rather than 16.'],
    [0x04, 'Wide codes', 'FontFlagsWideCodes', 'Whether the character codes are 16-bit rather than 8. Always set from SWF 6.'],
    [0x02, 'Italic', 'FontFlagsItalic', 'Whether it’s italic.'],
    [0x01, 'Bold', 'FontFlagsBold', 'Whether it’s bold.'],
];
const FONT_INFO_FLAGS: Flag[] = [
    [0x20, 'Small text', 'FontFlagsSmallText', 'Whether it’s drawn for small sizes, fitted to pixels.'],
    [0x10, 'Shift-JIS', 'FontFlagsShiftJIS', 'Whether its codes are Shift-JIS.'],
    [0x08, 'ANSI', 'FontFlagsANSI', 'Whether its codes are ANSI.'],
    [0x04, 'Italic', 'FontFlagsItalic', 'Whether it’s italic.'],
    [0x02, 'Bold', 'FontFlagsBold', 'Whether it’s bold.'],
    [0x01, 'Wide codes', 'FontFlagsWideCodes', 'Whether the codes are 16-bit rather than 8.'],
];
const EDIT_TEXT_FLAGS: Flag[] = [
    [0x0080, 'Has text', 'HasText', 'Whether text to start with follows.'],
    [0x0040, 'Word wrap', 'WordWrap', 'Whether lines wrap at the field’s edge.'],
    [0x0020, 'Multiline', 'Multiline', 'Whether it can have more than one line.'],
    [0x0010, 'Password', 'Password', 'Whether what’s typed is shown as asterisks.'],
    [0x0008, 'Read only', 'ReadOnly', 'Whether people can’t change it.'],
    [0x0004, 'Has a text color', 'HasTextColor', 'Whether a color follows.'],
    [0x0002, 'Has a maximum length', 'HasMaxLength', 'Whether the most characters it takes follows.'],
    [0x0001, 'Has a font', 'HasFont', 'Whether a font ID follows.'],
    [0x8000, 'Has a font class', 'HasFontClass', 'Whether the ActionScript 3 class of a font follows.'],
    [0x4000, 'Auto size', 'AutoSize', 'Whether it grows and shrinks to fit its text.'],
    [0x2000, 'Has layout', 'HasLayout', 'Whether its alignment, margins, indent and leading follow.'],
    [0x1000, 'Not selectable', 'NoSelect', 'Whether its text can’t be selected.'],
    [0x0800, 'Border', 'Border', 'Whether it has a border and a background.'],
    [0x0400, 'Was static', 'WasStatic', 'Whether it was static text in the authoring tool.'],
    [0x0200, 'HTML', 'HTML', 'Whether its text is HTML.'],
    [0x0100, 'Uses outlines', 'UseOutlines', 'Whether it’s drawn with the movie’s own font glyphs, rather than the computer’s fonts.'],
];
const FILE_ATTRIBUTES: Flag[] = [
    [0x40, 'Direct blitting', 'UseDirectBlit', 'Whether it asks to be drawn straight to the screen, by the graphics card.'],
    [0x20, 'Graphics card', 'UseGPU', 'Whether it asks for the graphics card to draw it.'],
    [0x10, 'Has metadata', 'HasMetadata', 'Whether it has a Metadata tag.'],
    [0x08, 'ActionScript 3', 'ActionScript3', 'Whether its ActionScript is version 3 (in DoABC tags); otherwise 1 or 2.'],
    [0x04, 'No cross-domain caching', 'SuppressCrossDomainCaching', 'Whether it mustn’t be cached across domains. Not in the spec; as Flash writes it.'],
    [0x02, 'Relative URLs', 'SWFRelativeUrls', 'Whether its URLs are relative to it. Not in the spec; as Flash writes it.'],
    [0x01, 'Uses the network', 'UseNetwork', 'Whether, opened from the computer, it may reach the network (and not the computer’s files).'],
];

const CSM_HINTS = ['Thin', 'Medium', 'Thick', 'Reserved'];

/**
 * Reads a tag's body into fields. Returns a value to show beside the tag (an ID, a name). `nested` reads a sprite's
 * tags.
 */
export function readTag(code: number, r: SwfReader, m: Movie, nested: (r: SwfReader) => void): string | undefined {
    const tag = TAG_NAMES[code];
    switch (code) {
        case 0:
        case 1:
            return;
        case 2:
        case 22:
        case 32:
        case 83: {
            const id = characterId(r, m, 'ShapeId', tag);
            m.where = `${tag} #${id}`;
            const bounds = r.rect('Bounds', 'ShapeBounds', 'The box the shape fits in, lines and all.');
            if (code === 83) {
                r.rect('Edge bounds', 'EdgeBounds', 'The box the shape’s outline fits in, without its lines’ thickness.');
                const b = r.bits();
                b.ub('Reserved', 'Reserved', 5, 'Not used: should be 0.');
                b.ub('Fill winding rule', 'UsesFillWindingRule', 1, 'Whether its fills use the non-zero winding rule (from SWF 10), rather than even-odd.', yesNo);
                b.ub('Non-scaling lines', 'UsesNonScalingStrokes', 1, 'Whether any line keeps its thickness when the shape is scaled.', yesNo);
                b.ub('Scaling lines', 'UsesScalingStrokes', 1, 'Whether any line is scaled with the shape.', yesNo);
                b.done();
            }
            shapeWithStyle(r, m, { shape: code === 2 ? 1 : code === 22 ? 2 : code === 32 ? 3 : 4 });
            return `#${id}, ${px(bounds.xMax - bounds.xMin)} × ${px(bounds.yMax - bounds.yMin)} px`;
        }
        case 46:
        case 84: {
            const id = characterId(r, m, 'CharacterId', tag);
            m.where = `${tag} #${id}`;
            r.rect('Start bounds', 'StartBounds', 'The box the shape fits in at the start of the morph.');
            r.rect('End bounds', 'EndBounds', 'The box it fits in at the end.');
            if (code === 84) {
                r.rect('Start edge bounds', 'StartEdgeBounds', 'The box the start shape’s outline fits in, without its lines’ thickness.');
                r.rect('End edge bounds', 'EndEdgeBounds', 'The box the end shape’s outline fits in.');
                const b = r.bits();
                b.ub('Reserved', 'Reserved', 6, 'Not used: should be 0.');
                b.ub('Non-scaling lines', 'UsesNonScalingStrokes', 1, 'Whether any line keeps its thickness when the shape is scaled.', yesNo);
                b.ub('Scaling lines', 'UsesScalingStrokes', 1, 'Whether any line is scaled with the shape.', yesNo);
                b.done();
            }
            const offset = r.u32('End edges at', 'Offset', 'Where the end shape starts, counted in bytes from after this field.', bytesLabel);
            const base = r.at;
            const k = { shape: code === 46 ? 3 : 4, morph: code === 46 ? 1 : 2 } as const;
            const fills = fillStyles(r, m, k);
            const lines = lineStyles(r, m, k);
            shape(r, m, k, 'Start edges', 'StartEdges', { fills, lines }, 'The shape at the start of the morph.');
            // Read in order, as JPEXS and Ruffle read them. Flash writes an offset of 0 for a morph with no edges, and then
            // no end shape at all.
            if (offset && base + offset > r.at && base + offset <= r.end)
                r.bytes('Unused', undefined, base + offset - r.at, 'Between the start shape’s end and where the offset says the end shape starts.');
            else if (offset && base + offset !== r.at) m.problems.add('morph-offset', m.where);
            if (r.left) shape(r, m, k, 'End edges', 'EndEdges', null, 'The shape at the end of the morph: the same records as the start’s, with only its edges and moves.');
            return `#${id}`;
        }
        case 4: {
            const id = r.u16('Character', 'CharacterId', 'The character ID of what’s put there.', (v) => `#${v}`);
            refers(m, id);
            const depth = r.u16('Depth', 'Depth', 'Which layer it’s drawn on: higher is in front.');
            r.matrix('Matrix', 'Matrix');
            if (r.left) r.cxform('Color transform', 'ColorTransform', false);
            return `#${id}, depth ${depth}`;
        }
        case 5: {
            const id = r.u16('Character', 'CharacterId', 'The character ID of what’s taken off.', (v) => `#${v}`);
            return `#${id}, depth ${r.u16('Depth', 'Depth', 'The layer it’s taken off.')}`;
        }
        case 28:
            return `Depth ${r.u16('Depth', 'Depth', 'The layer whatever is there is taken off.')}`;
        case 26:
        case 70: {
            const f = r.flags('Flags', 'PlaceFlags', 1, PLACE_FLAGS, 'What follows: each field below is there only if its flag is set.');
            const f2 = code === 70 ? r.flags('More flags', 'PlaceFlags3', 1, PLACE3_FLAGS, 'What else follows, from SWF 8. The top bit is reserved.') : 0;
            const depth = r.u16('Depth', 'Depth', 'Which layer it’s drawn on: higher is in front.');
            let className: string | undefined;
            if (f2 & 0x08 || (f2 & 0x10 && f & 0x02)) className = r.string('Class name', 'ClassName', 'The ActionScript 3 class it’s made from.');
            let id: number | undefined;
            if (f & 0x02) {
                id = r.u16('Character', 'CharacterId', 'The character ID of what’s put there.', (v) => `#${v}`);
                refers(m, id);
            }
            if (f & 0x04) r.matrix('Matrix', 'Matrix');
            if (f & 0x08) r.cxform('Color transform', 'ColorTransform', true);
            if (f & 0x10) r.u16('Ratio', 'Ratio', 'How far along a morph shape it is, from 0 (the start) to 65,535 (the end).');
            const name = f & 0x20 ? r.string('Name', 'Name', 'Its instance name, for ActionScript to find it by.') : undefined;
            if (f & 0x40) r.u16('Clip depth', 'ClipDepth', 'It masks the layers above it, up to this depth.');
            if (f2 & 0x01) filterList(r, 'SurfaceFilterList');
            if (f2 & 0x02) blendMode(r, 'BlendMode');
            // Flash sometimes sets the flag and leaves the byte out at the tag's end; Flash Player reads it as 0.
            if (f2 & 0x04 && r.left) r.u8('Cache as bitmap', 'BitmapCache', 'Whether it’s drawn once into a bitmap and reused: 0 for no.', yesNo);
            if (f2 & 0x20) r.u8('Visible', 'Visible', 'Whether it’s shown: 0 for no.', yesNo);
            if (f2 & 0x40) r.color('Background color', 'BackgroundColor', 'RGBA', 'The color drawn behind it.');
            if (f & 0x80) clipActions(r, m);
            return [id !== undefined && `#${id}`, className, `depth ${depth}`, name && `“${name}”`, f & 0x01 && !(f & 0x02) && 'moved'].filter(Boolean).join(', ');
        }
        case 6: {
            const id = characterId(r, m, 'CharacterID', tag);
            const d = r.bytes('Picture', 'JPEGData', r.left, 'A JPEG’s data, without the tables it’s coded with: those are in the JPEGTables tag. Open it under Contents to see its parts.');
            return `#${id}, ${pictureKind(d)}`;
        }
        case 8:
            r.bytes('JPEG tables', 'JPEGData', r.left, 'The quantization and Huffman tables of every DefineBits picture, as a JPEG with no picture.');
            return;
        case 21: {
            const id = characterId(r, m, 'CharacterId', tag);
            const d = r.bytes('Picture', 'ImageData', r.left, 'A JPEG with its tables, or from SWF 8 a PNG or GIF. Open it under Contents to see its parts.');
            return `#${id}, ${pictureKind(d)}`;
        }
        case 35:
        case 90: {
            const id = characterId(r, m, 'CharacterID', tag);
            const size = r.u32('Picture size', 'AlphaDataOffset', 'How many bytes the picture takes: its transparency comes after.', bytesLabel);
            if (code === 90) r.fixed8('Deblocking', 'DeblockParam', 'How strongly the JPEG’s blocks are smoothed, from 0 to 1. 8.8 fixed point.');
            if (size > r.left) throw new Error(`It says its picture is ${bytesLabel(size)}, more than the tag has left.`);
            const d = r.bytes('Picture', 'ImageData', size, 'A JPEG, or from SWF 8 a PNG or GIF (which carry their own transparency). Open it under Contents to see its parts.');
            if (r.left) {
                r.push(zlibField(r.data, r.at, r.left, 'Transparency', 'BitmapAlphaData', 'The JPEG’s transparency, a byte per pixel (0 transparent, 255 opaque), compressed with zlib.', m.steps));
                r.at = r.end;
            }
            return `#${id}, ${pictureKind(d)}`;
        }
        case 20:
        case 36: {
            const id = characterId(r, m, 'CharacterID', tag);
            const format = r.u8('Format', 'BitmapFormat', 'How the pixels are stored.', (v) => BITMAP_FORMATS[v] ?? `${v}, not a bitmap format`);
            if (!BITMAP_FORMATS[format]) throw new Error(`Its format is ${format}, which isn’t one the spec has.`);
            const w = r.u16('Width', 'BitmapWidth', 'How wide it is, in pixels.');
            const hgt = r.u16('Height', 'BitmapHeight', 'How tall it is, in pixels.');
            if (format === 3) r.u8('Colors', 'BitmapColorTableSize', 'How many colors its color table has, less 1.', (v) => n(v + 1));
            const pixels_ = code === 36 ? 'premultiplied ARGB' : format === 5 ? 'a padding byte then RGB' : format === 4 ? '15-bit RGB' : 'RGB';
            r.push(
                zlibField(
                    r.data,
                    r.at,
                    r.left,
                    'Pixels',
                    'ZlibBitmapData',
                    `The ${format === 3 ? 'color table (each color ' + (code === 36 ? 'RGBA' : 'RGB') + '), then each pixel’s color number' : `pixels, each ${pixels_}`}, rows padded to 4 bytes, compressed with zlib. Open it under Contents to see the picture.`,
                    m.steps
                )
            );
            r.at = r.end;
            return `#${id}, ${n(w)} × ${n(hgt)}, ${BITMAP_FORMATS[format]}`;
        }
        case 9:
            return r.color('Color', 'BackgroundColor', 'RGB');
        case 10: {
            const id = r.u16('Font ID', 'FontID', 'The number text uses for it.', (v) => `#${v}`);
            defines(m, id, tag);
            m.where = `${tag} #${id}`;
            const table = r.at;
            const first = r.left >= 2 ? r.view.getUint16(r.at, true) : 0;
            const glyphs = first >> 1;
            const offsets: number[] = [];
            const from = r.fields.length;
            r.list(
                1,
                (i) => i < glyphs,
                (i) => offsets.push(r.u16(`Glyph ${i}`, 'OffsetTable', 'Where the glyph’s shape starts, counted from the start of this table.', bytesLabel)),
                'offset'
            );
            r.group('Offsets', 'OffsetTable', from, table, plural(glyphs, 'glyph'), 'Where each glyph’s shape starts. The first says how many there are: it’s twice the count.');
            m.fonts.set(id, { glyphs });
            glyphShapes(r, m, table, offsets, r.end, id);
            return `#${id}, ${plural(glyphs, 'glyph')}`;
        }
        case 48:
        case 75: {
            const id = r.u16('Font ID', 'FontID', 'The number text uses for it.', (v) => `#${v}`);
            defines(m, id, tag);
            m.where = `${tag} #${id}`;
            const f = r.flags('Flags', 'FontFlags', 1, FONT2_FLAGS, 'Its style, and how its tables are stored.');
            r.u8('Language', 'LanguageCode', 'Which language’s line breaking its text follows.', (v) => LANGUAGES[v] ?? `${v}, not a language code`);
            const name = fontName(r);
            const glyphs = r.u16('Glyphs', 'NumGlyphs', 'How many glyphs it has.');
            const wideOffsets = !!(f & 0x08);
            const wide = !!(f & 0x04) || code === 75;
            const table = r.at;
            const size = wideOffsets ? 4 : 2;
            const offsets: number[] = [];
            // A font with no glyphs (one the computer's fonts stand in for) may end here, with no code table's offset.
            const hasCodeTable = glyphs > 0 || r.left >= size;
            if ((glyphs + (hasCodeTable ? 1 : 0)) * size > r.left) throw new Error(`Its ${plural(glyphs, 'glyph')}’ offsets would run past the end of the tag.`);
            for (let i = 0; i < glyphs; i++) offsets.push(wideOffsets ? r.view.getUint32(table + i * 4, true) : r.view.getUint16(table + i * 2, true));
            // The code table comes after the glyphs, but naming them needs it: it's read for that first.
            const codeTable = hasCodeTable ? (wideOffsets ? r.view.getUint32(table + glyphs * 4, true) : r.view.getUint16(table + glyphs * 2, true)) : 0;
            const codes: number[] = [];
            const codeSize = wide ? 2 : 1;
            if (table + codeTable + glyphs * codeSize <= r.end) for (let i = 0; i < glyphs; i++) codes.push(wide ? r.view.getUint16(table + codeTable + i * 2, true) : r.data[table + codeTable + i]);
            m.fonts.set(id, { glyphs, codes: codes.length === glyphs ? codes : undefined, wide, name });
            const from = r.fields.length;
            r.list(
                1,
                (i) => i < glyphs,
                (i) => (wideOffsets ? r.u32 : r.u16).call(r, glyphName('Glyph', m, id, i), 'OffsetTable', 'Where the glyph’s shape starts, counted from the start of this table.', bytesLabel),
                'offset'
            );
            if (hasCodeTable) (wideOffsets ? r.u32 : r.u16).call(r, 'Code table at', 'CodeTableOffset', 'Where the code table starts, counted from the start of the offsets.', bytesLabel);
            r.group('Offsets', 'OffsetTable', from, table, plural(glyphs, 'glyph'), 'Where each glyph’s shape starts, then where the code table does.');
            if (table + codeTable > r.end) throw new Error(`It says its code table starts ${bytesLabel(codeTable)} on, past the end of the tag.`);
            glyphShapes(r, m, table, offsets, table + codeTable, id, code === 75);
            if (r.at < table + codeTable) r.bytes('Unused', undefined, table + codeTable - r.at, 'Between the last glyph and the code table.');
            const codesFrom = r.fields.length;
            const codesAt = r.at;
            r.list(
                1,
                (i) => i < glyphs,
                (i) =>
                    (wide ? r.u16 : r.u8).call(
                        r,
                        glyphName('Glyph', m, id, i),
                        'CodeTable',
                        'The character the glyph is, as a Unicode code point (or, before SWF 6, as the font’s encoding says).',
                        unicodeLabel
                    ),
                'code'
            );
            r.group('Code table', 'CodeTable', codesFrom, codesAt, plural(glyphs, 'character'), 'Which character each glyph is, in the glyphs’ order.');
            if (f & 0x80) fontLayout(r, m, id, glyphs, wide);
            return `#${id} ${JSON.stringify(name)}, ${plural(glyphs, 'glyph')}`;
        }
        case 13:
        case 62: {
            const id = r.u16('Font ID', 'FontID', 'The DefineFont font this tells of.', (v) => `#${v}`);
            m.where = `${tag} #${id}`;
            const font = m.fonts.get(id);
            if (!font) m.problems.add('font', m.where);
            const name = fontName(r);
            const f = r.flags('Flags', 'FontFlags', 1, FONT_INFO_FLAGS, 'Its style, and how its codes are stored. The top 2 bits are reserved.');
            if (code === 62) r.u8('Language', 'LanguageCode', 'Which language’s line breaking its text follows.', (v) => LANGUAGES[v] ?? `${v}, not a language code`);
            const wide = !!(f & 0x01);
            const count = Math.floor(r.left / (wide ? 2 : 1));
            if (font && count !== font.glyphs) m.problems.add('font-info-count', m.where);
            const codes: number[] = [];
            const from = r.fields.length;
            const start = r.at;
            r.list(
                1,
                (i) => i < count,
                (i) => codes.push((wide ? r.u16 : r.u8).call(r, glyphName('Glyph', m, id, i), 'CodeTable', 'The character the glyph is.', unicodeLabel)),
                'code'
            );
            r.group('Code table', 'CodeTable', from, start, plural(count, 'character'), 'Which character each of the font’s glyphs is, in order.');
            if (font) {
                for (let i = codes.length; i < count; i++) codes.push(wide ? r.view.getUint16(start + i * 2, true) : r.data[start + i]);
                font.codes = codes;
                font.name = name;
            }
            return `#${id} ${JSON.stringify(name)}`;
        }
        case 91: {
            const id = r.u16('Font ID', 'FontID', 'The number text uses for it.', (v) => `#${v}`);
            defines(m, id, tag);
            const b = r.bits();
            b.ub('Reserved', 'FontFlagsReserved', 5, 'Not used: should be 0.');
            const data = b.ub('Has font data', 'FontFlagsHasFontData', 1, 'Whether the font itself follows; without it, the computer’s font of this name is used.', yesNo);
            b.ub('Italic', 'FontFlagsItalic', 1, 'Whether it’s italic.', yesNo);
            b.ub('Bold', 'FontFlagsBold', 1, 'Whether it’s bold.', yesNo);
            b.done();
            const name = r.string('Name', 'FontName', 'Its name.');
            if (data && r.left) r.bytes('Font', 'FontData', r.left, 'An OpenType font with CFF outlines. Open it under Contents to see its tables.');
            return `#${id} ${JSON.stringify(name)}`;
        }
        case 73: {
            const id = r.u16('Font ID', 'FontID', 'The DefineFont3 font the zones are for.', (v) => `#${v}`);
            m.where = `${tag} #${id}`;
            const font = m.fonts.get(id);
            if (!font) m.problems.add('font', m.where);
            const b = r.bits();
            b.ub('Stroke thickness', 'CSMTableHint', 2, 'How thick the font’s strokes are, which says how they’re fitted.', (v) => CSM_HINTS[v]);
            b.ub('Reserved', 'Reserved', 6, 'Not used: should be 0.');
            b.done();
            const from = r.fields.length;
            const start = r.at;
            const count = r.list(
                7,
                () => r.left > 0,
                (i) => {
                    const s = r.at;
                    const g = r.fields.length;
                    const zones = r.u8('Zones', 'NumZoneData', 'How many zones follow: 2, one across and one down.');
                    for (let z = 0; z < zones; z++) {
                        const zs = r.at;
                        const zg = r.fields.length;
                        const at = r.f16('Position', 'AlignmentCoordinate', 'Where the zone starts, in the font’s units (1,024 to the em).');
                        const range = r.f16('Size', 'Range', 'How wide the zone is.');
                        r.group(`Zone ${z + 1}`, 'ZONEDATA', zg, zs, `${at} to ${+(at + range).toPrecision(5)}`);
                    }
                    const zb = r.bits();
                    zb.ub('Reserved', 'Reserved', 6, 'Not used: should be 0.');
                    zb.ub('Down', 'ZoneMaskY', 1, 'Whether a zone fits it up and down.', yesNo);
                    zb.ub('Across', 'ZoneMaskX', 1, 'Whether a zone fits it across.', yesNo);
                    zb.done();
                    r.group(glyphName('Glyph', m, id, i), 'ZONERECORD', g, s, plural(zones, 'zone'));
                },
                'glyph'
            );
            r.group('Zones', 'ZoneTable', from, start, plural(count, 'glyph'), 'For each glyph, where its strokes are, so they can be fitted to pixels.');
            if (font && count !== font.glyphs) m.problems.add('zone-count', m.where);
            return `#${id}`;
        }
        case 88: {
            const id = r.u16('Font ID', 'FontID', 'The font this names.', (v) => `#${v}`);
            const name = r.string('Name', 'FontName', 'Its full name.');
            r.string('Copyright', 'FontCopyright', 'Who owns the font.');
            return `#${id} ${JSON.stringify(name)}`;
        }
        case 11:
        case 33: {
            const id = characterId(r, m, 'CharacterID', tag);
            m.where = `${tag} #${id}`;
            r.rect('Bounds', 'TextBounds', 'The box the text fits in.');
            r.matrix('Matrix', 'TextMatrix');
            const glyphBits = r.u8('Glyph bits', 'GlyphBits', 'How many bits each glyph’s number takes in the records.');
            const advanceBits = r.u8('Advance bits', 'AdvanceBits', 'How many bits each glyph’s advance takes.');
            const text = textRecords(r, m, code === 33, glyphBits, advanceBits);
            return `#${id}${text && !/^�*$/.test(text) ? `: ${JSON.stringify(text.length > 60 ? `${text.slice(0, 60)}…` : text)}` : ''}`;
        }
        case 37: {
            const id = characterId(r, m, 'CharacterID', tag);
            r.rect('Bounds', 'Bounds', 'The field’s box.');
            const f = r.flags('Flags', 'EditTextFlags', 2, EDIT_TEXT_FLAGS, 'What follows, and how the field behaves.');
            if (f & 0x01) {
                const font = r.u16('Font', 'FontID', 'The font ID of the font it’s set in.', (v) => `#${v}`);
                if (!m.fonts.has(font) && !m.imported.has(font)) m.problems.add('font', `${tag} #${id}`);
            }
            if (f & 0x8000) r.string('Font class', 'FontClass', 'The ActionScript 3 class of the font it’s set in.');
            if (f & 0x01 || f & 0x8000) r.u16('Size', 'FontHeight', 'How tall its font is drawn, in twips (a twentieth of a pixel).', pixels);
            if (f & 0x04) r.color('Text color', 'TextColor', 'RGBA');
            if (f & 0x02) r.u16('Maximum length', 'MaxLength', 'The most characters it takes.');
            if (f & 0x2000) {
                r.u8('Alignment', 'Align', 'How its lines are lined up.', (v) => ['Left', 'Right', 'Center', 'Justified'][v] ?? `${v}, not an alignment`);
                r.u16('Left margin', 'LeftMargin', 'The space at its left, in twips.', pixels);
                r.u16('Right margin', 'RightMargin', 'The space at its right, in twips.', pixels);
                r.u16('Indent', 'Indent', 'How far each paragraph’s first line is indented, in twips.', pixels);
                r.s16('Leading', 'Leading', 'The space between lines, in twips.', pixels);
            }
            const variable = r.string('Variable', 'VariableName', 'The ActionScript 1 or 2 variable its text is kept in.');
            const text = f & 0x80 ? r.string('Text', 'InitialText', 'The text it starts with.') : '';
            return `#${id}${variable ? ` ${variable}` : ''}${text ? `: ${JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text)}` : ''}`;
        }
        case 74: {
            const id = r.u16('Text', 'TextID', 'The character ID of the text these settings are for.', (v) => `#${v}`);
            const b = r.bits();
            b.ub(
                'Renderer',
                'UseFlashType',
                2,
                'Which renderer draws the text: the normal one, or the advanced one (FlashType, for small text).',
                (v) => ['Normal', 'Advanced'][v] ?? `${v}, not a renderer`
            );
            b.ub(
                'Grid fit',
                'GridFit',
                3,
                'How its glyphs are fitted to pixels: not at all, to whole pixels, or to thirds of a pixel (on LCD screens).',
                (v) => ['None', 'Pixel', 'Subpixel'][v] ?? `${v}, not a grid fit`
            );
            b.ub('Reserved', 'Reserved', 3, 'Not used: should be 0.');
            b.done();
            r.f32('Thickness', 'Thickness', 'How much thicker its strokes are drawn: 0 as the font has them.');
            r.f32('Sharpness', 'Sharpness', 'How much sharper their edges are drawn: 0 as the font has them.');
            if (r.left) r.u8('Reserved', 'Reserved', 'Not used: should be 0.');
            return `#${id}`;
        }
        case 12:
            m.where = tag;
            actions(r, m, 'Actions', 'Actions');
            return;
        case 59: {
            const id = r.u16('Sprite', 'SpriteID', 'The sprite these actions set up.', (v) => `#${v}`);
            m.where = `${tag} #${id}`;
            actions(r, m, 'Actions', 'Actions');
            return `#${id}`;
        }
        case 14: {
            const id = r.u16('Sound ID', 'SoundId', 'The number other tags use for it.', (v) => `#${v}`);
            defines(m, id, tag);
            m.where = `${tag} #${id}`;
            const { format, stereo } = soundFormatBits(r, 'Sound', ['Format', 'SoundFormat', 'How the sound is coded.']);
            const samples = r.u32('Samples', 'SoundSampleCount', 'How many samples it has (per channel).');
            if (format === 2) {
                r.s16('Seek', 'SeekSamples', 'How many samples at the start to skip: the MP3 encoder’s delay.');
                soundData(r, m, format, stereo, 'Sound', 'Mp3Frames', 'The MP3 frames. Open it under Contents to play it.');
            } else soundData(r, m, format, stereo, 'Sound', 'SoundData', 'The sound’s data. Open it under Contents to play it.');
            return `#${id}, ${SOUND_FORMATS[format] ?? 'unknown format'}, ${plural(samples, 'sample')}`;
        }
        case 15: {
            const id = r.u16('Sound', 'SoundId', 'The sound ID of what’s played.', (v) => `#${v}`);
            refers(m, id);
            return `#${id}: ${soundInfo(r)}`;
        }
        case 89: {
            const name = r.string('Class', 'SoundClassName', 'The ActionScript 3 class of the sound played.');
            soundInfo(r);
            return name;
        }
        case 18:
        case 45: {
            soundFormatBits(r, 'PlaybackSound', ['Reserved', 'Reserved', 'Not used: should be 0.'], 'The sample rate to play at: advice to Flash Player, which mixes at its own.');
            const { format, stereo } = soundFormatBits(r, 'StreamSound', ['Format', 'StreamSoundCompression', 'How the streaming sound is coded.']);
            m.streams.set(m.sprite, format * 2 + (stereo ? 1 : 0));
            r.u16('Samples per frame', 'StreamSoundSampleCount', 'How many samples each frame’s block has, on average.');
            if (format === 2 && r.left >= 2) r.s16('Seek', 'LatencySeek', 'How many samples at the start to skip: the MP3 encoder’s delay.');
            return SOUND_FORMATS[format] ?? 'Unknown format';
        }
        case 19: {
            const stream = m.streams.get(m.sprite);
            if (stream === undefined) m.problems.add('stream-head', tag);
            const format = stream === undefined ? -1 : stream >> 1;
            if (format === 2) {
                r.u16('Samples', 'SampleCount', 'How many samples this block has.');
                r.s16('Seek', 'SeekSamples', 'How many samples to skip at the start of this frame’s sound.');
                soundData(r, m, 2, false, 'Sound', 'Mp3Frames', 'This frame’s MP3 frames. Open the stream under Contents to play it all.');
            } else soundData(r, m, format, !!((stream ?? 0) & 1), 'Sound', 'StreamSoundData', 'This frame’s part of the streaming sound.');
            return;
        }
        case 17: {
            const id = r.u16('Button', 'ButtonId', 'The button these sounds are for.', (v) => `#${v}`);
            refers(m, id);
            const changes = ['Over up to idle', 'Idle to over up', 'Over up to over down', 'Over down to over up'];
            const notes = ['When the mouse leaves it.', 'When the mouse comes over it.', 'When it’s pressed.', 'When it’s let go.'];
            for (let i = 0; i < 4 && r.left; i++) {
                const s = r.at;
                const g = r.fields.length;
                const sound = r.u16('Sound', `ButtonSoundChar${i}`, `${notes[i]} The sound ID: 0 for none.`, (v) => (v ? `#${v}` : 'None'));
                if (sound) {
                    refers(m, sound);
                    soundInfo(r, 'Sound info', `ButtonSoundInfo${i}`);
                }
                r.group(changes[i], undefined, g, s, sound ? `#${sound}` : 'None', notes[i]);
            }
            return `#${id}`;
        }
        case 23: {
            const id = r.u16('Button', 'ButtonId', 'The button the color change is for.', (v) => `#${v}`);
            r.cxform('Color transform', 'ButtonColorTransform', false);
            return `#${id}`;
        }
        case 7: {
            const id = r.u16('Button ID', 'ButtonId', 'The number other tags use for it.', (v) => `#${v}`);
            defines(m, id, tag);
            m.where = `${tag} #${id}`;
            buttonRecords(r, m, false);
            actions(r, m, 'Actions', 'Actions');
            return `#${id}`;
        }
        case 34: {
            const id = r.u16('Button ID', 'ButtonId', 'The number other tags use for it.', (v) => `#${v}`);
            defines(m, id, tag);
            m.where = `${tag} #${id}`;
            const b = r.bits();
            b.ub('Reserved', 'ReservedFlags', 7, 'Not used: should be 0.');
            b.ub('Tracks as a menu', 'TrackAsMenu', 1, 'Whether it acts as a menu item: it takes a press dragged onto it from another button.', yesNo);
            b.done();
            const offsetAt = r.at;
            const offset = r.u16('Actions at', 'ActionOffset', 'Where its actions start, counted from this field: 0 for none.', (v) => (v ? bytesLabel(v) : 'None'));
            buttonRecords(r, m, true);
            if (offset && offsetAt + offset !== r.at) m.problems.add('button-offset', m.where);
            if (offset && r.left) condActions(r, m);
            return `#${id}`;
        }
        case 39: {
            const id = r.u16('Sprite ID', 'SpriteID', 'The number other tags use for it.', (v) => `#${v}`);
            defines(m, id, tag);
            const frames = r.u16('Frames', 'FrameCount', 'How many frames its timeline has.');
            nested(r);
            return `#${id}, ${plural(frames, 'frame')}`;
        }
        case 41: {
            r.u32('Product', 'productID', 'The Flex compiler that made it.', (v) => ({ 0: 'Unknown', 1: 'Macromedia Flex for J2EE', 2: 'Macromedia Flex for .NET', 3: 'Adobe Flex' })[v] ?? String(v));
            r.u32('Edition', 'edition', 'Which edition of it.', (v) => ['Developer', 'Full commercial', 'Non-commercial', 'Trial', 'Educational', 'Not for resale', 'Free'][v] ?? String(v));
            const major = r.u8('Major version', 'majorVersion', 'The compiler’s major version.');
            const minor = r.u8('Minor version', 'minorVersion', 'The compiler’s minor version.');
            const low = r.u32('Build (low)', 'buildLow', 'The low 32 bits of its build number.');
            const high = r.u32('Build (high)', 'buildHigh', 'The high 32 bits of its build number.');
            if (r.left >= 8) {
                const ms = Number(r.view.getBigUint64(r.at, true));
                r.bytes(
                    'Compiled',
                    'compilationDate',
                    8,
                    'When it was compiled: milliseconds since 1970, UTC.',
                    Number.isFinite(ms) && ms < 8.64e15
                        ? new Date(ms)
                              .toISOString()
                              .replace('T', ' ')
                              .replace(/\.\d+Z$/, ' UTC')
                        : n(ms)
                );
            }
            return `${major}.${minor} build ${n(high * 2 ** 32 + low)}`;
        }
        case 43: {
            const name = r.string('Label', 'Name', 'The frame’s name.');
            if (r.left) r.u8('Named anchor', 'NamedAnchorFlag', 'Whether the browser can go to the frame by its name, as a page anchor (SWF 6 and later).', yesNo);
            return name;
        }
        case 56:
        case 57:
        case 71:
        case 76: {
            const url = code === 57 || code === 71 ? r.string('URL', 'URL', 'The movie the characters are brought from.') : '';
            if (code === 71) {
                r.u8('Reserved', 'Reserved', 'Must be 1.');
                r.u8('Reserved', 'Reserved', 'Must be 0.');
            }
            const count = r.u16('Count', code === 76 ? 'NumSymbols' : 'Count', code === 76 ? 'How many characters are given classes.' : 'How many characters follow.');
            const from = r.fields.length;
            const start = r.at;
            const names: string[] = [];
            r.list(
                3,
                (i) => i < count,
                (i) => {
                    const s = r.at;
                    const g = r.fields.length;
                    const id = r.u16('Character', 'Tag', code === 76 ? 'The character ID: 0 is the movie itself, whose class is its main one.' : 'The character ID.', (v) => `#${v}`);
                    if (code === 57 || code === 71) m.imported.add(id);
                    const name = r.string(code === 76 ? 'Class' : 'Name', 'Name', code === 76 ? 'Its ActionScript 3 class.' : 'The name it goes by.');
                    if (names.length < 3) names.push(name);
                    r.group(`${code === 76 ? 'Symbol' : 'Asset'} ${i + 1}`, undefined, g, s, code === 76 && id === 0 ? `${name} (the main class)` : `#${id} ${name}`);
                },
                code === 76 ? 'symbol' : 'asset'
            );
            if (count) r.group(code === 76 ? 'Symbols' : 'Assets', undefined, from, start, plural(count, code === 76 ? 'symbol' : 'asset'));
            if (code === 76) return count === 1 ? names[0] : plural(count, 'class');
            return `${plural(count, 'asset')}${url ? ` from ${url}` : ''}`;
        }
        case 24:
        case 58:
        case 64:
            // Protect has a password too, from SWF 5, as EnableDebugger's: Flash writes a 2-byte 0 before it, as EnableDebugger2's.
            if (code === 64 || (code === 24 && r.left > 2 && r.data[r.at] === 0 && r.data[r.at + 1] === 0)) r.u16('Reserved', 'Reserved', 'Not used: always 0.');
            if (r.left) r.string('Password', 'Password', 'The password’s MD5 hash, as crypt() writes it ($1$, a salt, and the hash).');
            return;
        case 60: {
            const id = characterId(r, m, 'CharacterID', tag);
            const frames = r.u16('Frames', 'NumFrames', 'How many frames the video has.');
            const w = r.u16('Width', 'Width', 'How wide it is, in pixels.');
            const hgt = r.u16('Height', 'Height', 'How tall it is, in pixels.');
            const b = r.bits();
            b.ub('Reserved', 'VideoFlagsReserved', 4, 'Not used: should be 0.');
            b.ub(
                'Deblocking',
                'VideoFlagsDeblocking',
                3,
                'How strongly the blocks the picture is coded in are smoothed.',
                (v) => ['As the video says', 'Off', 'Level 1', 'Level 2', 'Level 3', 'Level 4'][v] ?? `${v}, not a level`
            );
            b.ub('Smoothing', 'VideoFlagsSmoothing', 1, 'Whether the video is smoothed when it’s scaled.', yesNo);
            b.done();
            const codec = r.u8('Codec', 'CodecID', 'How its frames are coded.', (v) => VIDEO_CODECS[v] ?? `${v}, not a codec`);
            m.videos.set(id, codec);
            return `#${id}, ${n(w)} × ${n(hgt)}, ${plural(frames, 'frame')}, ${VIDEO_CODECS[codec] ?? 'unknown codec'}`;
        }
        case 61: {
            const id = r.u16('Video', 'StreamID', 'The video stream this frame is of.', (v) => `#${v}`);
            refers(m, id);
            const frame = r.u16('Frame', 'FrameNum', 'Which frame of the video it is, from 0.');
            videoData(r, m, m.videos.get(id));
            return `#${id} frame ${n(frame)}`;
        }
        case 63:
            r.bytes('UUID', 'UUID', 16, 'Matches the one in the SWD debug file made with this movie.', Array.from(r.data.subarray(r.at, r.at + 16), (b) => b.toString(16).padStart(2, '0')).join(''));
            return;
        case 65:
            r.u16('Recursion depth', 'MaxRecursionDepth', 'How deep ActionScript may call into itself.');
            return `${n(r.u16('Timeout', 'ScriptTimeoutSeconds', 'How long ActionScript may run before Flash Player asks to stop it, in seconds.', (v) => `${n(v)} s`))} s`;
        case 66:
            r.u16('Depth', 'Depth', 'The layer of the character this is for.');
            return `Tab index ${r.u16('Tab index', 'TabIndex', 'Where it comes in the order the Tab key moves through.')}`;
        case 69: {
            const f = r.flags('Flags', 'FileAttributes', 1, FILE_ATTRIBUTES, 'What the movie uses and may do. The top bit is reserved.');
            if (r.left) r.u24('Reserved', 'Reserved', 'Not used: should be 0.');
            return f & 0x08 ? 'ActionScript 3' : 'ActionScript 1 or 2';
        }
        case 72:
        case 82: {
            let name = '';
            if (code === 82) {
                r.u32('Flags', 'Flags', 'Whether the code is run as soon as it’s loaded (0), or only when it’s first used (1, kDoAbcLazyInitializeFlag).', (v) =>
                    v & 1 ? 'Lazy initialize' : 'Run at once'
                );
                name = r.string('Name', 'Name', 'A name for the code, from the compiler.');
            }
            m.where = `${tag}${name ? ` “${name}”` : ''}`;
            const value = readAbc(r, m);
            return [name, value].filter(Boolean).join(', ');
        }
        case 77: {
            const text = r.string('XML', 'Metadata', 'XMP metadata, as RDF in XML.');
            // Highlighted only when it is XML: a file can hold anything here.
            const f = r.fields.at(-1);
            if (!r.quiet && f?.term === 'Metadata' && looksLikeXml(text)) f.language = 'xml';
            return;
        }
        case 78: {
            const id = r.u16('Character', 'CharacterId', 'The sprite or button the grid is for.', (v) => `#${v}`);
            refers(m, id);
            r.rect('Center', 'Splitter', 'The middle of the 9-slice grid: what’s outside it, the corners and edges, isn’t stretched as much.');
            return `#${id}`;
        }
        case 86: {
            const scenes = r.encodedU32('Scenes', 'SceneCount', 'How many scenes follow.');
            const from = r.fields.length;
            const start = r.at;
            r.list(
                3,
                (i) => i < scenes,
                (i) => {
                    const s = r.at;
                    const g = r.fields.length;
                    const frame = r.encodedU32('First frame', 'Offset', 'The frame the scene starts at, from 0.');
                    const name = r.string('Name', 'Name', 'The scene’s name.');
                    r.group(`Scene ${i + 1}`, undefined, g, s, `${name}, from frame ${n(frame + 1)}`);
                },
                'scene'
            );
            if (scenes) r.group('Scenes', undefined, from, start, plural(scenes, 'scene'));
            const labels = r.encodedU32('Frame labels', 'FrameLabelCount', 'How many frame labels follow.');
            const lFrom = r.fields.length;
            const lStart = r.at;
            r.list(
                3,
                (i) => i < labels,
                (i) => {
                    const s = r.at;
                    const g = r.fields.length;
                    const frame = r.encodedU32('Frame', 'FrameNum', 'The frame the label is on, from 0.');
                    const name = r.string('Label', 'FrameLabel', 'The label.');
                    r.group(`Label ${i + 1}`, undefined, g, s, `${name}, frame ${n(frame + 1)}`);
                },
                'label'
            );
            if (labels) r.group('Labels', undefined, lFrom, lStart, plural(labels, 'label'));
            return `${plural(scenes, 'scene')}, ${plural(labels, 'label')}`;
        }
        case 87: {
            const id = characterId(r, m, 'Tag', tag);
            r.u32('Reserved', 'Reserved', 'Must be 0.');
            r.bytes('Data', 'Data', r.left, 'The file, whole. Open it under Contents.');
            return `#${id}`;
        }
        case 93: {
            r.u16('Reserved', 'Reserved', 'Not used: should be 0.');
            if (r.left)
                r.bytes(
                    'Password',
                    'PasswordHash',
                    32,
                    'The SHA-256 hash of the password Adobe Scout needs to gather from the movie.',
                    Array.from(r.data.subarray(r.at, r.at + 32), (b) => b.toString(16).padStart(2, '0')).join('')
                );
            return;
        }
    }
    if (r.left) r.bytes('Data', undefined, r.left, TAGS[code] ? 'What it holds isn’t broken down: the spec doesn’t give its fields.' : 'A tag the spec doesn’t have: what it holds is unknown.');
    return;
}

/** FontNameLen and FontName: a name with its length in front, a byte. */
function fontName(r: SwfReader): string {
    const length = r.u8('Name length', 'FontNameLen', 'How many bytes its name takes.');
    const name = r.text(r.data.subarray(r.at, r.at + Math.min(length, r.left))).replace(/\0+$/, '');
    if (length > r.left) throw new PastEnd('name');
    r.bytes('Name', 'FontName', length, 'Its name.', name);
    return name;
}

/** A glyph's name, with its character when its font's code table says. */
const glyphName = (word: string, m: Movie, font: number, i: number) => {
    const c = glyphCharacter(m, font, i);
    return c === undefined ? `${word} ${i}` : `${word} ${i} “${c}”`;
};

const unicodeLabel = (v: number) => {
    const shown = v >= 0x20 && v !== 0x7f && !(v >= 0x80 && v < 0xa0) && !(v >= 0xd800 && v < 0xe000) ? ` ${String.fromCodePoint(v)}` : '';
    return `U+${v.toString(16).toUpperCase().padStart(4, '0')}${shown}`;
};

/** The glyphs' shapes of DefineFont, DefineFont2 and DefineFont3, each from its offset to the next (or `end`). */
function glyphShapes(r: SwfReader, m: Movie, table: number, offsets: number[], end: number, font: number, big = false): void {
    const from = r.fields.length;
    const start = r.at;
    let last = r.at;
    const count = r.list(
        14,
        (i) => i < offsets.length,
        (i) => {
            const at = table + offsets[i];
            const next = i + 1 < offsets.length ? table + offsets[i + 1] : end;
            if (at !== last || next < at || next > end) {
                throw new Error(`Its glyph ${i}’s offset (${n(offsets[i])}) ${next < at ? 'comes after the next glyph’s' : next > end ? 'runs past the end' : 'doesn’t follow the glyph before it'}.`);
            }
            // An empty glyph (a space's, in some fonts) has no shape at all; Flash Player draws nothing.
            if (next === at) return;
            const g = r.sub(next - at);
            shape(
                g,
                m,
                { shape: 1 },
                glyphName('Glyph', m, font, i),
                'SHAPE',
                { fills: 1, lines: 0 },
                big ? 'The glyph’s outline, in the font’s units: 20,480 to the em.' : 'The glyph’s outline, in the font’s units: 1,024 to the em.'
            );
            if (g.left) g.bytes('Unused', undefined, g.left, 'After the glyph’s end record, before the next glyph.');
            append(r.fields, g.fields);
            r.at = next;
            last = next;
        },
        'glyph'
    );
    r.group('Glyphs', 'GlyphShapeTable', from, start, plural(count, 'glyph'), 'Each glyph’s outline, as a shape with one fill.');
}

/** DefineFont2 and DefineFont3's layout: ascent, descent, leading, each glyph's advance and bounds, then kerning. */
function fontLayout(r: SwfReader, m: Movie, font: number, glyphs: number, wide: boolean): void {
    r.s16('Ascent', 'FontAscent', 'How far the font reaches above the baseline, in its units.');
    r.s16('Descent', 'FontDescent', 'How far it reaches below the baseline, in its units.');
    r.s16('Leading', 'FontLeading', 'The space between lines, in its units.');
    let from = r.fields.length;
    let start = r.at;
    r.list(
        1,
        (i) => i < glyphs,
        (i) => r.s16(glyphName('Glyph', m, font, i), 'FontAdvanceTable', 'How far along the next glyph goes, in the font’s units.'),
        'advance'
    );
    r.group('Advances', 'FontAdvanceTable', from, start, plural(glyphs, 'glyph'), 'How far along the next glyph goes after each one.');
    from = r.fields.length;
    start = r.at;
    r.list(
        6,
        (i) => i < glyphs,
        (i) => r.rect(glyphName('Glyph', m, font, i), 'FontBoundsTable', 'The box the glyph fits in, in the font’s units.'),
        'box'
    );
    r.group('Bounds', 'FontBoundsTable', from, start, plural(glyphs, 'glyph'), 'The box each glyph fits in. Flash Player doesn’t use them.');
    // Flash leaves the kerning count out of some fonts, at the tag's end.
    if (!r.left) return;
    const count = r.u16('Kerning pairs', 'KerningCount', 'How many kerning pairs follow.');
    from = r.fields.length;
    start = r.at;
    const char = (c: number) => (c >= 0x20 ? String.fromCodePoint(c) : `U+${c.toString(16).toUpperCase().padStart(4, '0')}`);
    r.list(
        4,
        (i) => i < count,
        (i) => {
            const s = r.at;
            const g = r.fields.length;
            const a = (wide ? r.u16 : r.u8).call(r, 'First', 'FontKerningCode1', 'The first character of the pair.', unicodeLabel);
            const b = (wide ? r.u16 : r.u8).call(r, 'Second', 'FontKerningCode2', 'The character after it.', unicodeLabel);
            const by = r.s16('Adjustment', 'FontKerningAdjustment', 'How much nearer (negative) or farther the second goes, in the font’s units.');
            r.group(`Pair ${i + 1}`, 'KERNINGRECORD', g, s, `“${char(a)}${char(b)}”: ${by > 0 ? '+' : ''}${n(by)}`);
        },
        'pair'
    );
    if (count) r.group('Kerning', 'FontKerningTable', from, start, plural(count, 'pair'), 'Pairs of characters set nearer together, or farther apart, than their advances say.');
}

/** A VideoFrame's data, broken down as FLV's is for the same codecs. */
function videoData(r: SwfReader, m: Movie, codec: number | undefined): void {
    const from = r.at;
    const to = r.end;
    let kids: Field[] = [];
    let value = bytesLabel(to - from);
    let term = 'VideoData';
    if (!r.quiet && to > from) {
        try {
            if (codec === 2) {
                kids = h263Fields(r.data, from, to);
                term = 'H263VIDEOPACKET';
                value = kids.find((k) => k.term === 'PictureType')?.value?.split(':')[0] ?? value;
            } else if (codec === 3 || codec === 6) {
                kids = screenFields(r.data, from, to, codec === 6, m.flv);
                term = codec === 6 ? 'SCREENV2VIDEOPACKET' : 'SCREENVIDEOPACKET';
            } else if (codec === 4) {
                const v = vp6Fields(r.data, from, to);
                kids = v.fields;
                value = v.value;
                term = 'VP6SWFVIDEOPACKET';
            } else if (codec === 5 && to - from >= 3) {
                term = 'VP6SWFALPHAVIDEOPACKET';
                const offset = (r.data[from] << 16) | (r.data[from + 1] << 8) | r.data[from + 2];
                kids.push(
                    field(
                        'Alpha at',
                        from,
                        3,
                        `${n(offset)} bytes on`,
                        'Where the transparency’s frame starts, counted from the picture’s. Big-endian, unlike the rest of the SWF.',
                        'OffsetToAlpha',
                        offset
                    )
                );
                const alpha = Math.min(to, from + 3 + offset);
                const v = vp6Fields(r.data, from + 3, alpha);
                kids.push({ name: 'Picture', offset: from + 3, length: alpha - from - 3, value: v.value, term: 'Data', children: v.fields });
                value = v.value;
                if (alpha < to)
                    kids.push({
                        name: 'Alpha',
                        offset: alpha,
                        length: to - alpha,
                        value: vp6Fields(r.data, alpha, to).value,
                        term: 'AlphaData',
                        note: 'The transparency, as a VP6 frame of its own: brightness only.',
                    });
            }
        } catch (e) {
            if (!(e instanceof BitsPastEnd)) throw e;
            const last = kids.reduce((most, k) => Math.max(most, k.offset + k.length), from);
            kids = [...kids, field('Cut short', last, to - last, bytesLabel(to - last), 'The header goes on past the end of the tag.')];
        }
        m.budget.left -= fieldCount(kids);
    }
    r.at = to;
    r.push({ ...field('Video', from, to - from, value, 'The coded frame. Open the video under Contents to play it.', term), ...(kids.length ? { children: kids } : {}) });
}
