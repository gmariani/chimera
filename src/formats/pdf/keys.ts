import { ENCODING_NAMES } from './encoding-names';
import { ACTION_TYPES } from './document';
import type { IndirectObject } from './file';
import { Dict, Name, Ref, Stream, type Value } from './syntax';

/**
 * What PDF's dictionaries are, and what each of their keys means, for the structure tree: ISO 32000-1:2008's tables
 * for each kind of dictionary (named in each kind's note), in plain words. A key means different things in different
 * dictionaries (/N is a named action's command, an object stream's count, an ICC profile's components; /Filter is a
 * stream's encoding but an encryption dictionary's security handler), so a dictionary's kind is worked out first: from
 * its /Type, its /S, or the key that leads to it (the trailer's /Info leads to the document information, which has no
 * /Type of its own).
 */

export interface KeyInfo {
    /** What it is, in plain words. */
    name: string;
    /** What the specification says it is. */
    note: string;
    /** The kind of dictionary (or stream, or array) its value is, directly or through a reference. */
    leads?: string;
    /** The kind of each item, when its value is an array of them. */
    items?: string;
    /** What its values mean: names (without the slash) and numbers. */
    values?: Record<string, string>;
    /** How to read its value: a date, a box on the page, bytes, a byte offset, or flags. */
    as?: 'date' | 'box' | 'rect' | 'dest' | 'bytes' | 'offset' | 'perms' | 'fontFlags' | 'annotFlags' | 'sigFlags';
    /** What its number counts. */
    unit?: string;
    /** Its value is pairs: a name, then what it names (a name tree's /Names). */
    pairs?: boolean;
}

export interface DictKind {
    /** What it is, in plain words. */
    name: string;
    /** What it's for, and the specification's table. */
    note: string;
    keys: Record<string, KeyInfo>;
    /** Keys that depend on another key's value: an action's /S, an annotation's /Subtype. */
    by?: { key: string; kinds: Record<string, Record<string, KeyInfo>> };
    /** Every key not listed: a map from names to things, such as a page's fonts. */
    any?: KeyInfo;
    /** Other kinds whose keys it can have too: a form field merged with its widget annotation. */
    also?: string[];
    /** For a stream: what its data is. */
    data?: string;
    /** For a stream's kind: what it is when the key leads to a dictionary instead (an appearance's /N: a form, or a dictionary of them by state). */
    asDict?: string;
}

const k = (name: string, note: string, more: Partial<KeyInfo> = {}): KeyInfo => ({ name, note, ...more });

export const FILTERS: Record<string, string> = {
    FlateDecode: 'Deflate (zlib) compression',
    LZWDecode: 'LZW compression',
    ASCIIHexDecode: 'hex digits',
    ASCII85Decode: 'ASCII85 text',
    RunLengthDecode: 'run-length compression',
    CCITTFaxDecode: 'CCITT fax compression',
    JBIG2Decode: 'JBIG2 (black and white pictures)',
    DCTDecode: 'a JPEG picture',
    JPXDecode: 'a JPEG 2000 picture',
    Crypt: 'a crypt filter',
    // Abbreviations, which only inline images may use (section 8.9.7).
    AHx: 'hex digits',
    A85: 'ASCII85 text',
    LZW: 'LZW compression',
    Fl: 'Deflate (zlib) compression',
    RL: 'run-length compression',
    CCF: 'CCITT fax compression',
    DCT: 'a JPEG picture',
};

const COLOR_SPACES: Record<string, string> = {
    DeviceGray: 'Gray',
    DeviceRGB: 'RGB',
    DeviceCMYK: 'CMYK',
    CalGray: 'Calibrated gray',
    CalRGB: 'Calibrated RGB',
    Lab: 'CIE L*a*b*',
    Pattern: 'A pattern',
};

const ENCODINGS: Record<string, string> = {
    StandardEncoding: 'Adobe standard',
    WinAnsiEncoding: 'Windows Latin 1 (code page 1252)',
    MacRomanEncoding: 'Mac OS Roman',
    MacExpertEncoding: 'Mac expert (small capitals and old-style figures)',
    'Identity-H': 'Identity, horizontal: two-byte codes that are the glyphs’ CIDs',
    'Identity-V': 'Identity, vertical: two-byte codes that are the glyphs’ CIDs',
    ...Object.fromEntries(Object.entries(ENCODING_NAMES).map(([name, { what }]) => [name, what])),
};

const YES_NO = { true: 'yes', false: 'no' };

/** Keys every stream has (table 5). */
const STREAM_KEYS: Record<string, KeyInfo> = {
    Length: k('Length', 'How many bytes of data the stream has, as stored: from the end of line after “stream” to the one before “endstream”.', { unit: 'bytes', leads: 'Length' }),
    Filter: k('Filters', 'How the data is encoded, in the order to undo it: compressed, or a picture format.', { values: FILTERS }),
    DecodeParms: k('Filter settings', 'Settings for each filter, such as the PNG predictor a Deflate stream was made with.', { leads: 'DecodeParms', items: 'DecodeParms' }),
    F: k('External file', 'The data is in another file, named here, and the stream’s own data is ignored.'),
    FFilter: k('External file’s filters', 'How the external file’s data is encoded.', { values: FILTERS }),
    FDecodeParms: k('External file’s filter settings', 'Settings for each of the external file’s filters.'),
    DL: k('Decoded length', 'How many bytes the data is once decoded. It’s only a hint.', { unit: 'bytes' }),
};

/** Keys every dictionary can have. */
const ANY_KEYS: Record<string, KeyInfo> = {
    Type: k('Type', 'What kind of dictionary this is.'),
    Subtype: k('Subtype', 'Which kind it is, within its type.'),
    Metadata: k('XMP metadata', 'Metadata for this part of the document, as XMP (XML).', { leads: 'Metadata' }),
};

const TRAILER_KEYS: Record<string, KeyInfo> = {
    Size: k('Number of objects', 'One more than the highest object number: how many entries the cross-reference table has, counting object 0.'),
    Prev: k('Previous section', 'Where the cross-reference section before this one starts. It’s there when the file was updated after it was first saved.', { as: 'offset' }),
    Root: k('Catalog', 'The document’s catalog, where a reader starts: it leads to the pages, the bookmarks, the form and everything else.', { leads: 'Catalog' }),
    Encrypt: k('Encryption', 'How the file’s strings and streams are encrypted. A reader needs it before it can read anything else.', { leads: 'Encrypt' }),
    Info: k('Document information', 'The document’s title, author, dates and the programs that made it.', { leads: 'Info' }),
    ID: k('File identifiers', 'Two strings: the first made when the file was first saved, the second changed each time it’s saved. Encryption uses the first.'),
    // Not in the standard: old versions of Acrobat wrote it.
    DocChecksum: k('Checksum (Acrobat’s)', 'An MD5 hash of the file that old versions of Acrobat wrote. Not in the standard, and nothing checks it.', { as: 'bytes' }),
    XRefStm: k(
        'Cross-reference stream',
        'Where a cross-reference stream starts, for readers of PDF 1.5 and later, in a file that keeps a plain table for older readers too (a hybrid file). The stream can list objects the table doesn’t.',
        { as: 'offset' }
    ),
};

const ACTION_KEYS: Record<string, Record<string, KeyInfo>> = {
    GoTo: { D: k('Goes to', 'The place it goes to: a page and how to show it, or a name for one.', { as: 'dest' }) },
    GoToR: {
        F: k('File', 'The other PDF it opens.', { leads: 'Filespec' }),
        D: k('Place', 'The place in that file it goes to: a page number, counting from 0, and how to show it, or a name for one.', { as: 'dest' }),
        NewWindow: k('In a new window', 'Whether the file opens in a new window.', { values: YES_NO }),
    },
    GoToE: {
        F: k('File', 'The file it opens, when it’s not this one.', { leads: 'Filespec' }),
        D: k('Place', 'The place in the attached file it goes to.'),
        NewWindow: k('In a new window', 'Whether the file opens in a new window.', { values: YES_NO }),
        T: k('Target', 'Which attached file it opens: a path through attachments to it.'),
    },
    Launch: {
        F: k('Program or file', 'The program it starts, or the file it opens with whatever program opens it.', { leads: 'Filespec' }),
        Win: k('For Windows', 'What to start on Windows: the program (/F), what to pass it (/P), the folder (/D), and whether to open or print (/O).'),
        Mac: k('For Mac OS', 'What to start on Mac OS.'),
        Unix: k('For Unix', 'What to start on Unix.'),
        NewWindow: k('In a new window', 'Whether a document it opens opens in a new window.', { values: YES_NO }),
    },
    URI: {
        URI: k('Web address', 'The web address it opens.'),
        IsMap: k('Sends where it was clicked', 'Whether the address gets the position clicked added, as an image map’s does.', { values: YES_NO }),
    },
    Named: {
        N: k(
            'Command',
            'Which of the reader’s own commands it runs, as if chosen from its menus: NextPage, PrevPage, FirstPage and LastPage are in the standard; readers have more of their own, such as Print.',
            {
                values: {
                    NextPage: 'Go to the next page',
                    PrevPage: 'Go to the previous page',
                    FirstPage: 'Go to the first page',
                    LastPage: 'Go to the last page',
                    Print: 'Print (the reader’s own command, not one in the standard)',
                },
            }
        ),
    },
    SubmitForm: {
        F: k('Sent to', 'Where the form’s data is sent: a web address.', { leads: 'Filespec' }),
        Fields: k('Fields', 'Which fields are sent, or left out (by /Flags); all of them when it’s not there.'),
        Flags: k('Flags', 'How the data is sent, one bit each: which fields, and as what (an HTML form, FDF, XFDF or the whole PDF).'),
        CharSet: k('Character set', 'The character set field values are sent in.'),
    },
    ResetForm: {
        Fields: k('Fields', 'Which fields are reset, or left (by /Flags); all of them when it’s not there.'),
        Flags: k('Flags', 'Bit 1 set: reset every field but those in /Fields.'),
    },
    ImportData: { F: k('File', 'The file the form is filled from (FDF).', { leads: 'Filespec' }) },
    JavaScript: { JS: k('Script', 'The JavaScript it runs: a string, or a stream when it’s long.', { leads: 'Script' }) },
    Hide: {
        T: k('Annotations', 'The annotations it shows or hides, or the fields by name.'),
        H: k('Hides', 'Whether it hides them (yes) or shows them (no).', { values: YES_NO }),
    },
    Sound: {
        Sound: k('Sound', 'The sound it plays.'),
        Volume: k('Volume', 'How loud, from -1 to 1.'),
        Synchronous: k('Waits', 'Whether everything waits for it to finish.'),
        Repeat: k('Repeats', 'Whether it plays over and over.'),
        Mix: k('Mixed', 'Whether it plays along with other sounds.'),
    },
    Movie: {
        Annotation: k('Movie annotation', 'The movie annotation it plays.'),
        T: k('Title', 'The title of the movie annotation it plays.'),
        Operation: k('Operation', 'Play, stop, pause or resume.'),
    },
    Rendition: {
        R: k('Media', 'The media to play.'),
        AN: k('Screen annotation', 'The screen annotation it plays in.'),
        OP: k('Operation', 'What it does: play, stop, pause, resume, or play after stopping what plays.'),
        JS: k('Script', 'JavaScript it runs, in place of the operation.', { leads: 'Script' }),
    },
    SetOCGState: { State: k('State', 'Which layers to turn on, off, or toggle.'), PreserveRB: k('Keeps radio buttons', 'Whether layers that work like radio buttons stay so.') },
    Trans: { Trans: k('Transition', 'The transition to show the display update with.') },
    GoTo3DView: { TA: k('3D annotation', 'The 3D annotation it changes.'), V: k('View', 'The view to show.') },
    RichMediaExecute: {
        TA: k('Rich media annotation', 'The rich media annotation it sends the command to.'),
        TI: k('Instance', 'Which of its media gets the command.'),
        CMD: k('Command', 'The command, and what it’s passed.'),
    },
    Thread: { D: k('Article', 'The article it goes to.'), B: k('Bead', 'The bead in the article it goes to.') },
};

const ANNOTATION_TYPES: Record<string, string> = {
    Text: 'A note (a sticky note’s icon)',
    Link: 'A link',
    FreeText: 'A text box',
    Line: 'A line',
    Square: 'A rectangle',
    Circle: 'An ellipse',
    Polygon: 'A polygon',
    PolyLine: 'Lines',
    Highlight: 'A highlight',
    Underline: 'An underline',
    Squiggly: 'A squiggly underline',
    StrikeOut: 'A strikeout',
    Stamp: 'A stamp',
    Caret: 'A caret (where text goes)',
    Ink: 'A freehand drawing',
    Popup: 'A pop-up note',
    FileAttachment: 'An attached file',
    Sound: 'A sound',
    Movie: 'A movie',
    Widget: 'A form field',
    Screen: 'Media (a screen to play it in)',
    PrinterMark: 'A printer’s mark',
    TrapNet: 'A trap network',
    Watermark: 'A watermark',
    '3D': 'A 3D model',
    Redact: 'A redaction',
    RichMedia: 'Rich media (Flash or video)',
    Projection: 'A projection',
};

const FIELD_KEYS: Record<string, KeyInfo> = {
    FT: k('Field type', 'What kind of field it is.', {
        values: { Btn: 'A button (a push button, check box or radio button)', Tx: 'Text', Ch: 'A choice (a list or a drop-down)', Sig: 'A signature' },
    }),
    Parent: k('Parent field', 'The field it’s under: its full name starts with that field’s.', { leads: 'Field' }),
    Kids: k('Kids', 'The fields under it, or its widgets: where it shows on the pages.', { items: 'Field' }),
    T: k('Name', 'Its name, the last part of its full name (its parents’ names first, with periods between).'),
    TU: k('Name for people', 'Its name as shown to people: in a tooltip, or read aloud.'),
    TM: k('Export name', 'The name its value is sent under.'),
    Ff: k('Field flags', 'Flags that depend on its type, one bit each: read-only, required, multiline, password, and others.'),
    V: k('Value', 'Its value.'),
    DV: k('Default value', 'The value it goes back to when the form is reset.'),
    // The standard has /DR only on the form, but programs put it on fields too.
    DR: k('Resources', 'Fonts and other resources its look draws with. The standard puts these on the form; programs put them on fields too.', { leads: 'Resources' }),
    AA: k('Actions on events', 'Actions run as someone types in it, as it’s shown, when it changes, and when other fields change.', { leads: 'AnnotAA' }),
    DA: k('Default look', 'How its text is shown: a font, size and color, as content operators.'),
    Q: k('Alignment', 'Where its text sits.', { values: { 0: 'Left', 1: 'Center', 2: 'Right' } }),
    DS: k('Default style', 'Its rich text’s default style, as CSS.'),
    RV: k('Rich text value', 'Its value as rich text (XHTML).'),
    MaxLen: k('Most characters', 'How many characters it holds, at most.'),
    Opt: k('Options', 'The choices it offers, or the values for its buttons.'),
    TI: k('First shown', 'The first choice shown in its list.'),
    I: k('Selected', 'Which choices are selected, by their place in the list.'),
    Lock: k('Locks', 'The fields signing it locks.'),
    SV: k('Seed values', 'What signing it may use.'),
};

const DECODE_PARMS: Record<string, KeyInfo> = {
    Predictor: k('Predictor', 'How the rows were turned into differences before compressing, so they compress better: TIFF’s predictor 2, or PNG’s row filters (10 and up).', {
        values: {
            1: 'None',
            2: 'TIFF predictor 2',
            10: 'PNG, None on every row',
            11: 'PNG, Sub on every row',
            12: 'PNG, Up on every row',
            13: 'PNG, Average on every row',
            14: 'PNG, Paeth on every row',
            15: 'PNG, chosen for each row',
        },
    }),
    Colors: k('Colors', 'How many color components each sample has, for the predictor.'),
    BitsPerComponent: k('Bits per component', 'How many bits each color component takes, for the predictor.', { unit: 'bits' }),
    Columns: k('Columns', 'How many samples each row has.'),
    EarlyChange: k('Early change', 'Whether LZW codes grow a bit early, one code before they need to (1, the default) or not (0).'),
    K: k('Encoding', 'Which CCITT encoding: Group 4 (below 0), Group 3 one-dimensional (0), or Group 3 mixed (above 0).'),
    EndOfLine: k('End-of-line codes', 'Whether rows end with end-of-line codes.', { values: YES_NO }),
    EncodedByteAlign: k('Byte aligned', 'Whether each row starts on a byte.', { values: YES_NO }),
    Rows: k('Rows', 'How many rows the picture has.'),
    EndOfBlock: k('End-of-block code', 'Whether the data ends with an end-of-block code.', { values: YES_NO }),
    BlackIs1: k('Black is 1', 'Whether 1 bits are black (yes) or white (no).', { values: YES_NO }),
    DamagedRowsBeforeError: k('Damaged rows allowed', 'How many damaged rows in a row are put up with before giving up.'),
    JBIG2Globals: k('JBIG2 globals', 'The JBIG2 segments every page shares.'),
    ColorTransform: k('Color transform', 'Whether the JPEG’s colors were transformed (YCbCr): 1 yes, 0 no.'),
};

const AA = (when: string) => k(`Action ${when}`, `The action run ${when}.`, { leads: 'Action' });

export const DICTS: Record<string, DictKind> = {
    Trailer: { name: 'Trailer', note: 'Where a reader finds the catalog, the document information, the encryption, and the section before (table 15).', keys: TRAILER_KEYS },
    XRef: {
        name: 'Cross-reference stream',
        note: 'A cross-reference table as a stream, since PDF 1.5: its dictionary is the trailer too (tables 15 and 17).',
        keys: {
            ...TRAILER_KEYS,
            Index: k('Object numbers', 'The ranges of object numbers the entries are for: a first number and a count for each. Without it, the entries are for 0 to /Size − 1.'),
            W: k(
                'Field sizes',
                'How many bytes each of an entry’s three fields takes: its type, then two that depend on it (where the object is, and its generation or place in an object stream). A size of 0 leaves the field out.'
            ),
        },
        data: 'The entries, one for each object: a type (0 free, 1 in the file, 2 in an object stream), then two numbers, each as many bytes as /W says. Usually compressed, often with a PNG predictor.',
    },
    ObjStm: {
        name: 'Object stream',
        note: 'Objects packed together into one stream and compressed, since PDF 1.5 (table 16).',
        keys: {
            N: k('Number of objects', 'How many objects are packed in it.'),
            First: k('Where the objects start', 'Where the first object starts in the decoded data. Before it are pairs of numbers: each object’s number, and where it starts counting from here.', {
                unit: 'bytes in',
            }),
            Extends: k('Extends', 'Another object stream this one adds to.', { leads: 'ObjStm' }),
        },
        data: 'The objects, compressed together: a list of each one’s number and where it starts, then the objects themselves, without “obj” and “endobj”. A scanner reading the file’s bytes as they are can’t see inside.',
    },
    Catalog: {
        name: 'Catalog',
        note: 'The root of the document: where reading it starts, and where the pages, bookmarks, form, names and actions on opening are found (table 28).',
        keys: {
            Version: k('PDF version', 'The version it follows, when that’s later than the header says: an update can raise it without rewriting the header.'),
            Extensions: k('Extensions', 'Developer extensions to the PDF version it follows, such as Adobe’s extension levels.'),
            Pages: k('Page tree', 'The root of the page tree, which holds every page.', { leads: 'Pages' }),
            PageLabels: k('Page labels', 'How pages are numbered for display (i, ii, iii, then 1, 2, 3).'),
            Names: k('Names', 'Things the document refers to by name: places in it, document-level scripts, attached files.', { leads: 'Names' }),
            Dests: k('Named places', 'Places in the document, by name: the older way, before the name dictionary.', { leads: 'DestsMap' }),
            ViewerPreferences: k('Viewer preferences', 'How the reader’s window should look when it opens it.', { leads: 'ViewerPreferences' }),
            PageLayout: k('Page layout', 'How the pages are laid out when it opens.', {
                values: {
                    SinglePage: 'One page at a time',
                    OneColumn: 'One column, scrolling',
                    TwoColumnLeft: 'Two columns, odd pages on the left',
                    TwoColumnRight: 'Two columns, odd pages on the right',
                    TwoPageLeft: 'Two pages at a time, odd pages on the left',
                    TwoPageRight: 'Two pages at a time, odd pages on the right',
                },
            }),
            PageMode: k('Page mode', 'What shows beside the pages when it opens.', {
                values: {
                    UseNone: 'Just the pages',
                    UseOutlines: 'The pages, with the bookmarks',
                    UseThumbs: 'The pages, with thumbnails of them',
                    FullScreen: 'Full screen',
                    UseOC: 'The pages, with the layers',
                    UseAttachments: 'The pages, with the attached files',
                },
            }),
            Outlines: k('Bookmarks', 'The root of the bookmarks (the outline).', { leads: 'Outlines' }),
            Threads: k('Articles', 'Article threads: text that runs across pages, to be read in order.'),
            OpenAction: k('When it opens', 'What happens when the document opens: a place to show, or an action to run. An action here runs without anyone clicking anything.', {
                leads: 'Action',
                as: 'dest',
            }),
            AA: k('Actions on events', 'Actions run before it closes, before and after it’s saved, and before and after it’s printed.', { leads: 'DocAA' }),
            URI: k('Web address base', 'The base relative web addresses in its links are taken from.'),
            AcroForm: k('Form', 'The document’s form: its fields, and how they’re shown.', { leads: 'AcroForm' }),
            Metadata: k('XMP metadata', 'The document’s metadata, as XMP (XML).', { leads: 'Metadata' }),
            StructTreeRoot: k('Structure tree', 'The document’s logical structure (headings, paragraphs, tables), for accessibility and reflowing: it’s a tagged PDF.', { leads: 'StructTreeRoot' }),
            MarkInfo: k('Tagging', 'Whether it’s a tagged PDF, and how.', { leads: 'MarkInfo' }),
            Lang: k('Language', 'The language its text is in, as a language tag (en-US).'),
            SpiderInfo: k('Web capture', 'How the web pages captured into it were captured.'),
            OutputIntents: k('Output intents', 'The color conditions it’s made to be printed or shown in (PDF/A and PDF/X need them).', { items: 'OutputIntent' }),
            PieceInfo: k('Program data', 'Data the programs that edited it keep for themselves.'),
            OCProperties: k('Layers', 'Its optional content: layers that can be shown and hidden.'),
            Perms: k('Permissions', 'Signatures that limit what may be changed (DocMDP), or unlock a reader’s features (UR3).'),
            Legal: k('Legal attestation', 'What in it could change how it looks, for a signed document.'),
            Requirements: k('Requirements', 'What a reader must support to show it properly.'),
            Collection: k('Portfolio', 'It’s a portfolio: its attached files are shown as a list in place of its pages.'),
            NeedsRendering: k('Needs rendering', 'Whether its XFA form must be drawn from the form’s XML before it’s shown.', { values: YES_NO }),
            DSS: k('Validation data', 'Certificates, revocation lists and responses to check its signatures long after they were made (PAdES).'),
            AF: k('Associated files', 'Files tied to the document as a whole (PDF/A-3).'),
        },
    },
    Pages: {
        name: 'Page tree node',
        note: 'A node of the page tree: it holds pages, or more nodes, and what they inherit (table 29).',
        keys: {
            Parent: k('Parent', 'The node above this one; the root has none.', { leads: 'Pages' }),
            Kids: k('Kids', 'The nodes and pages right below this one, in page order.'),
            Count: k('Page count', 'How many pages are below this node, in all.', { unit: 'pages' }),
            Resources: k('Resources', 'Fonts, pictures and colors for pages below that don’t have their own.', { leads: 'Resources' }),
            MediaBox: k('Page size', 'The page size for pages below that don’t give their own: left, bottom, right and top, in points (1/72 inch).', { as: 'box' }),
            CropBox: k('Visible area', 'What of each page is shown, for pages below that don’t give their own.', { as: 'box' }),
            Rotate: k('Rotation', 'How far pages below are turned clockwise, unless they say otherwise.', { unit: 'degrees' }),
        },
    },
    Page: {
        name: 'Page',
        note: 'A page: its size, what it draws, and what’s on it (table 30).',
        keys: {
            Parent: k('Parent', 'The page tree node it’s under.', { leads: 'Pages' }),
            LastModified: k('Last changed', 'When it was last changed.', { as: 'date' }),
            Resources: k('Resources', 'The fonts, pictures, colors and graphics states its content draws with, each under the name the content uses.', { leads: 'Resources' }),
            MediaBox: k('Page size', 'The page’s paper: left, bottom, right and top, in points (1/72 inch).', { as: 'box' }),
            CropBox: k('Visible area', 'What of the page is shown and printed; the whole page when it’s not given.', { as: 'box' }),
            BleedBox: k('Bleed area', 'What’s kept when the page is printed to be trimmed.', { as: 'box' }),
            TrimBox: k('Trimmed size', 'The finished page, after trimming.', { as: 'box' }),
            ArtBox: k('Content area', 'Where the page’s meaningful content is.', { as: 'box' }),
            BoxColorInfo: k('Box colors', 'How a reader should show the page’s boxes.'),
            Contents: k('Content', 'What the page draws: a content stream, or an array of them read as one.', { leads: 'Content', items: 'Content' }),
            Rotate: k('Rotation', 'How far the page is turned clockwise when shown: a multiple of 90.', { unit: 'degrees' }),
            Group: k('Transparency group', 'How the page’s transparent parts are blended.', { leads: 'Group' }),
            Thumb: k('Thumbnail', 'A small picture of the page.', { leads: 'Image' }),
            B: k('Article beads', 'The parts of article threads on the page.'),
            Dur: k('Shown for', 'In a presentation, how long the page shows before the next.', { unit: 'seconds' }),
            Trans: k('Transition', 'How the page appears in a presentation.'),
            Annots: k('Annotations', 'What’s on the page besides its content: links, notes, form fields, stamps.', { items: 'Annot' }),
            AA: k('Actions on events', 'Actions run when the page opens and when it closes.', { leads: 'PageAA' }),
            Metadata: k('XMP metadata', 'The page’s metadata, as XMP (XML).', { leads: 'Metadata' }),
            PieceInfo: k('Program data', 'Data the programs that edited it keep for themselves.'),
            StructParents: k('Structure key', 'Where its marked content is in the structure tree’s lookup.'),
            ID: k('Web capture ID', 'The digital identifier of the page it was captured from.'),
            PZ: k('Zoom', 'The zoom it was captured at.'),
            SeparationInfo: k('Separation', 'The colorant it’s a separation of.'),
            Tabs: k('Tab order', 'The order the Tab key moves through its annotations and fields.', { values: { R: 'Row by row', C: 'Column by column', S: 'In structure order' } }),
            TemplateInstantiated: k('From template', 'The name of the template it was made from.'),
            PresSteps: k('Presentation steps', 'Steps of a presentation shown on the page.'),
            UserUnit: k('Unit', 'How big a unit is on the page, in points (1/72 inch): 1 unless the page is bigger than 14,400 units.'),
            VP: k('Viewports', 'Areas of the page with their own measures, as for a map.'),
        },
    },
    Resources: {
        name: 'Resources',
        note: 'What content draws with, each under the name the content uses for it (table 33).',
        keys: {
            ExtGState: k('Graphics states', 'Graphics states, by the names the content sets them by (with gs).', { leads: 'ExtGStateMap' }),
            ColorSpace: k('Color spaces', 'Color spaces, by the names the content picks them by (with cs and CS).', { leads: 'ColorSpaceMap' }),
            Pattern: k('Patterns', 'Patterns, by the names the content paints with.', { leads: 'PatternMap' }),
            Shading: k('Shadings', 'Smooth shadings, by the names the content paints them by (with sh).', { leads: 'ShadingMap' }),
            XObject: k('Pictures and forms', 'Pictures and forms, by the names the content draws them by (with Do).', { leads: 'XObjectMap' }),
            Font: k('Fonts', 'Fonts, by the names the content picks them by (with Tf).', { leads: 'FontMap' }),
            ProcSet: k('Procedure sets', 'Which PostScript procedure sets printing it needs. Obsolete since PDF 1.4, and ignored.'),
            Properties: k('Marked-content properties', 'Properties marked content refers to by name.'),
        },
    },
    FontMap: { name: 'Fonts', note: 'Fonts, by the names the content picks them by (table 33).', keys: {}, any: k('', 'A font, under the name the content picks it by (with Tf).', { leads: 'Font' }) },
    XObjectMap: {
        name: 'Pictures and forms',
        note: 'Pictures and forms, by the names the content draws them by (table 33).',
        keys: {},
        any: k('', 'A picture or form, under the name the content draws it by (with Do).'),
    },
    ExtGStateMap: {
        name: 'Graphics states',
        note: 'Graphics states, by the names the content sets them by (table 33).',
        keys: {},
        any: k('', 'A graphics state, under the name the content sets it by (with gs).', { leads: 'ExtGState' }),
    },
    Content: {
        name: 'Page content',
        note: 'A content stream: what a page draws (section 7.8.2).',
        keys: {},
        data: 'The page’s drawing instructions: operators such as BT (begin text), Tf (pick a font), Tj (show text), re (a rectangle) and Do (draw a picture), each after its operands.',
    },
    Font: {
        name: 'Font',
        note: 'A font: what kind it is, its glyphs’ widths, and how its codes map to them (tables 111, 112, 117 and 121).',
        keys: {
            Subtype: k('Font type', 'What kind of font it is.', {
                values: {
                    Type1: 'Type 1 (PostScript)',
                    MMType1: 'Multiple master Type 1',
                    TrueType: 'TrueType',
                    Type3: 'Type 3 (glyphs drawn by PDF content)',
                    Type0: 'Type 0 (composite: codes of more than one byte)',
                    CIDFontType0: 'CID font with CFF glyphs',
                    CIDFontType2: 'CID font with TrueType glyphs',
                },
            }),
            Name: k('Name (obsolete)', 'The name content used for it in PDF 1.0. Ignored since.'),
            BaseFont: k('Font name', 'The font’s PostScript name. Six capitals and a plus in front (ABCDEF+) mean only the glyphs used are embedded: it’s a subset.'),
            FirstChar: k('First code', 'The first character code /Widths gives a width for.'),
            LastChar: k('Last code', 'The last character code /Widths gives a width for.'),
            Widths: k('Widths', 'Each code’s glyph width, from the first code to the last, in thousandths of the text size.', { leads: 'Widths' }),
            FontDescriptor: k('Font descriptor', 'The font’s measurements and flags, and the font file itself when it’s embedded.', { leads: 'FontDescriptor' }),
            Encoding: k('Encoding', 'Which glyph each character code draws: a standard encoding, or a dictionary of differences from one.', { values: ENCODINGS, leads: 'Encoding' }),
            ToUnicode: k('To Unicode', 'A CMap saying what text each code is, for copying and searching.', { leads: 'CMap' }),
        },
        by: {
            key: 'Subtype',
            kinds: {
                Type0: { DescendantFonts: k('CID font', 'The CID font that holds its glyphs: an array of one.', { items: 'Font' }) },
                CIDFontType0: {
                    CIDSystemInfo: k('Character collection', 'Which character collection its CIDs number: a registry, an ordering and a supplement.', { leads: 'CIDSystemInfo' }),
                    DW: k('Default width', 'The width of any glyph /W doesn’t give, in thousandths of the text size.'),
                    W: k('Widths', 'Widths for CIDs and ranges of them, in thousandths of the text size.', { leads: 'Widths' }),
                    DW2: k('Default vertical metrics', 'For vertical writing: where glyphs sit, and how far each moves down.'),
                    W2: k('Vertical metrics', 'Vertical metrics for CIDs and ranges of them.'),
                },
                CIDFontType2: {
                    CIDSystemInfo: k('Character collection', 'Which character collection its CIDs number: a registry, an ordering and a supplement.', { leads: 'CIDSystemInfo' }),
                    DW: k('Default width', 'The width of any glyph /W doesn’t give, in thousandths of the text size.'),
                    W: k('Widths', 'Widths for CIDs and ranges of them, in thousandths of the text size.', { leads: 'Widths' }),
                    DW2: k('Default vertical metrics', 'For vertical writing: where glyphs sit, and how far each moves down.'),
                    W2: k('Vertical metrics', 'Vertical metrics for CIDs and ranges of them.'),
                    CIDToGIDMap: k('CID to glyph', 'Which TrueType glyph each CID is: Identity (the same number), or a stream of two bytes for each.', { leads: 'CIDToGIDMap' }),
                },
                Type3: {
                    FontBBox: k('Glyph bounds', 'The smallest box that holds every glyph laid on top of each other, in glyph space.', { as: 'rect' }),
                    FontMatrix: k('Font matrix', 'How glyph space maps to text space: often [0.001 0 0 0.001 0 0], thousandths.'),
                    CharProcs: k('Glyph procedures', 'The content stream that draws each glyph, by the glyph’s name.', { leads: 'CharProcs' }),
                    Resources: k('Resources', 'What the glyphs’ content streams draw with.', { leads: 'Resources' }),
                },
            },
        },
    },
    FontDescriptor: {
        name: 'Font descriptor',
        note: 'A font’s measurements and flags, and the font file when it’s embedded (table 122).',
        keys: {
            FontName: k('Font name', 'The font’s PostScript name, as the font has it.'),
            FontFamily: k('Family', 'The font’s family name.'),
            FontStretch: k('Width class', 'How wide or narrow it is, from UltraCondensed to UltraExpanded.'),
            FontWeight: k('Weight', 'How heavy it is: 100 to 900, where 400 is normal and 700 bold.'),
            Flags: k('Flags', 'What sort of font it is, one bit each: fixed pitch, serif, symbolic, script, nonsymbolic, italic, all capitals, small capitals, forced bold.', { as: 'fontFlags' }),
            FontBBox: k('Glyph bounds', 'The smallest box that holds every glyph laid on top of each other, in thousandths of the text size.', { as: 'rect' }),
            ItalicAngle: k('Italic angle', 'How far its upright strokes lean from vertical, counterclockwise: negative for fonts that lean right.', { unit: 'degrees' }),
            Ascent: k('Ascent', 'How far above the baseline its tallest letters reach, in thousandths of the text size.'),
            Descent: k('Descent', 'How far below the baseline its letters reach (a negative number), in thousandths of the text size.'),
            Leading: k('Line spacing', 'The space between lines, in thousandths of the text size.'),
            CapHeight: k('Capital height', 'How tall its flat capitals are, in thousandths of the text size.'),
            XHeight: k('x-height', 'How tall its flat lowercase letters are, in thousandths of the text size.'),
            StemV: k('Vertical stem width', 'How thick its upright strokes are.'),
            StemH: k('Horizontal stem width', 'How thick its level strokes are.'),
            AvgWidth: k('Average width', 'How wide its glyphs are on average, in thousandths of the text size.'),
            MaxWidth: k('Widest glyph', 'How wide its widest glyph is, in thousandths of the text size.'),
            MissingWidth: k('Missing width', 'The width used for codes /Widths doesn’t cover.'),
            FontFile: k('Font file (Type 1)', 'The embedded font: a Type 1 font.', { leads: 'FontFile' }),
            FontFile2: k('Font file (TrueType)', 'The embedded font: a TrueType font.', { leads: 'FontFile' }),
            FontFile3: k('Font file (CFF or OpenType)', 'The embedded font, of the kind its /Subtype says: CFF, or OpenType.', { leads: 'FontFile' }),
            CharSet: k('Glyphs in the subset', 'The names of the glyphs a Type 1 subset has.'),
            CIDSet: k('CIDs in the subset', 'A bit for each CID, saying whether the subset has it.', { leads: 'CIDSet' }),
            Style: k('Style', 'The font’s style, as a Panose classification.', { leads: 'FontStyle' }),
            Lang: k('Language', 'The language the font is for.'),
            FD: k('Descriptors for glyph classes', 'Font descriptors for classes of glyphs in a CID font.'),
        },
    },
    FontFile: {
        name: 'Font file',
        note: 'An embedded font file (table 124).',
        keys: {
            Length1: k('Clear-text length', 'Type 1: how long its clear-text part is. TrueType: how long the font is once decoded.', { unit: 'bytes' }),
            Length2: k('Encrypted length', 'How long its encrypted part is (Type 1).', { unit: 'bytes' }),
            Length3: k('Trailer length', 'How long its trailer of zeros and cleartomark is (Type 1).', { unit: 'bytes' }),
            Subtype: k('Font format', 'What the font file is.', { values: { Type1C: 'A Type 1 font in CFF', CIDFontType0C: 'A CID font in CFF', OpenType: 'OpenType' } }),
            Metadata: k('XMP metadata', 'The font’s metadata, as XMP (XML).', { leads: 'Metadata' }),
        },
        data: 'The font file itself, as a font program would read it.',
    },
    Encoding: {
        name: 'Encoding',
        note: 'Which glyph each character code draws: a standard encoding, with differences (table 114).',
        keys: {
            BaseEncoding: k('Base encoding', 'The standard encoding the differences are from.', { values: ENCODINGS }),
            Differences: k('Differences', 'Codes whose glyph isn’t the base encoding’s: a code, then the names of the glyphs from that code on.'),
        },
    },
    CIDSystemInfo: {
        name: 'Character collection',
        note: 'Which character collection a CID font’s CIDs number (table 116).',
        keys: {
            Registry: k('Registry', 'Who made the collection: Adobe, for the usual ones.'),
            Ordering: k('Ordering', 'Which collection: Japan1, GB1, CNS1, Korea1, or Identity (CIDs that are simply glyph numbers).'),
            Supplement: k('Supplement', 'Which version of the collection: each supplement adds characters.'),
        },
    },
    CIDToGIDMap: {
        name: 'CID to glyph map',
        note: 'Which TrueType glyph each CID is (table 117).',
        keys: {},
        data: 'Two bytes for each CID, from CID 0 on: the number of its glyph in the TrueType font.',
    },
    Fonts: { name: 'CID font', note: 'A Type 0 font’s CID font, in an array of one (table 121).', keys: {} },
    Annots: { name: 'Annotations', note: 'A page’s annotations (table 30).', keys: {} },
    Fields: { name: 'Form fields', note: 'Form fields (table 218).', keys: {} },
    Contents: { name: 'Page contents', note: 'A page’s content streams, read as one (table 30).', keys: {} },
    CMap: {
        name: 'To Unicode map',
        note: 'A CMap from a font’s codes to the text they are (section 9.10.3).',
        keys: {},
        data: 'A CMap: PostScript-like text that maps character codes, and ranges of them, to Unicode.',
    },
    Widths: { name: 'Glyph widths', note: 'Each code’s glyph width, in thousandths of the text size.', keys: {} },
    Length: { name: 'Stream length', note: 'How many bytes a stream’s data has, given in an object of its own.', keys: {} },
    Image: {
        name: 'Picture',
        note: 'A picture: its size, its colors, and its pixels (table 89).',
        keys: {
            Subtype: k('Kind', 'What kind of external object it is.', { values: { Image: 'A picture', Form: 'A form (content drawn wherever it’s used)' } }),
            Width: k('Width', 'How many pixels wide it is.', { unit: 'pixels' }),
            Height: k('Height', 'How many pixels high it is.', { unit: 'pixels' }),
            ColorSpace: k('Color space', 'What its colors are in: gray, RGB, CMYK, or a palette or profile.', { values: COLOR_SPACES }),
            BitsPerComponent: k('Bits per component', 'How many bits each color component of a pixel takes: 1, 2, 4, 8 or 16.', { unit: 'bits' }),
            Intent: k('Rendering intent', 'How its colors are matched to the device’s.'),
            ImageMask: k('Stencil', 'Whether it’s a stencil: 1 bit a pixel, painting the current color where the bits say.', { values: YES_NO }),
            Mask: k('Mask', 'What of it is see-through: a stencil picture, or ranges of colors.', { leads: 'Image' }),
            SMask: k('Soft mask', 'A grayscale picture saying how opaque each pixel is.', { leads: 'Image' }),
            SMaskInData: k('Mask in the data', 'Whether a JPEG 2000 picture’s own transparency is used.'),
            Decode: k('Decode', 'How sample values map to the color space’s range: a pair for each component.'),
            Interpolate: k('Smoothed', 'Whether it should be smoothed when it’s scaled up.', { values: YES_NO }),
            Alternates: k('Alternates', 'Other versions of it, such as one for printing.'),
            Name: k('Name (obsolete)', 'The name content used for it in PDF 1.0. Ignored since.'),
            StructParent: k('Structure key', 'Where it is in the structure tree’s lookup.'),
            ID: k('Web capture ID', 'The digital identifier of where it was captured from.'),
            OPI: k('OPI', 'A link to a high-resolution version, for prepress (Open Prepress Interface).'),
            Metadata: k('XMP metadata', 'The picture’s metadata, as XMP (XML).', { leads: 'Metadata' }),
            OC: k('Layer', 'The layer it’s in.'),
        },
        data: 'The pixels, row after row, or a picture file: JPEG for DCTDecode, JPEG 2000 for JPXDecode.',
    },
    Form: {
        asDict: 'LookStates',
        name: 'Form XObject',
        note: 'Content drawn wherever it’s used, like a page within a page (table 95).',
        keys: {
            Subtype: k('Kind', 'What kind of external object it is.', { values: { Image: 'A picture', Form: 'A form (content drawn wherever it’s used)' } }),
            FormType: k('Form type', 'Always 1.'),
            BBox: k('Bounds', 'Where it draws, in its own space: left, bottom, right, top.', { as: 'rect' }),
            Matrix: k('Matrix', 'How its space maps to the space it’s drawn in.'),
            Resources: k('Resources', 'What its content draws with.', { leads: 'Resources' }),
            Group: k('Transparency group', 'How its transparent parts are blended.', { leads: 'Group' }),
            Ref: k('Reference', 'A page of another PDF it shows.'),
            Metadata: k('XMP metadata', 'Its metadata, as XMP (XML).', { leads: 'Metadata' }),
            PieceInfo: k('Program data', 'Data the programs that edited it keep for themselves.'),
            LastModified: k('Last changed', 'When it was last changed.', { as: 'date' }),
            StructParent: k('Structure key', 'Where it is in the structure tree’s lookup.'),
            StructParents: k('Structure key', 'Where its marked content is in the structure tree’s lookup.'),
            OPI: k('OPI', 'A link to a high-resolution version, for prepress.'),
            OC: k('Layer', 'The layer it’s in.'),
            Name: k('Name (obsolete)', 'The name content used for it in PDF 1.0. Ignored since.'),
        },
        data: 'Drawing instructions, like a page’s content, drawn wherever it’s used.',
    },
    ExtGState: {
        name: 'Graphics state',
        note: 'Settings content sets all at once by name (with gs): lines, blending, opacity (table 58).',
        keys: {
            LW: k('Line width', 'How thick lines are.'),
            LC: k('Line cap', 'How lines end.', { values: { 0: 'Square, at the end', 1: 'Round', 2: 'Square, past the end' } }),
            LJ: k('Line join', 'How lines meet at corners.', { values: { 0: 'Mitered', 1: 'Round', 2: 'Beveled' } }),
            ML: k('Miter limit', 'How long a mitered corner may get before it’s beveled.'),
            D: k('Dash pattern', 'Lines’ dashes and gaps, and where the pattern starts.'),
            RI: k('Rendering intent', 'How colors are matched to the device’s.'),
            OP: k('Overprint (lines)', 'Whether lines print over other inks instead of knocking them out.', { values: YES_NO }),
            op: k('Overprint (filling)', 'Whether filling prints over other inks instead of knocking them out.', { values: YES_NO }),
            OPM: k('Overprint mode', 'How overprinting treats zero components.'),
            Font: k('Font', 'A font and size to set.'),
            BG: k('Black generation', 'How black is made from CMY.'),
            BG2: k('Black generation', 'How black is made from CMY, or Default.'),
            UCR: k('Undercolor removal', 'How much CMY black replaces.'),
            UCR2: k('Undercolor removal', 'How much CMY black replaces, or Default.'),
            TR: k('Transfer function', 'How colors are adjusted for the device.'),
            TR2: k('Transfer function', 'How colors are adjusted for the device, or Default.'),
            HT: k('Halftone', 'The halftone screen.'),
            FL: k('Flatness', 'How closely curves are followed.'),
            SM: k('Smoothness', 'How smoothly shadings are drawn.'),
            SA: k('Stroke adjustment', 'Whether lines are adjusted to the device’s pixels.', { values: YES_NO }),
            BM: k('Blend mode', 'How colors combine with what’s under them: Normal paints over it.'),
            SMask: k('Soft mask', 'How opaque what’s drawn is, from a mask; /None for none.', { leads: 'Mask' }),
            CA: k('Opacity (lines)', 'How opaque lines are: from 0, see-through, to 1, solid.'),
            ca: k('Opacity (filling)', 'How opaque filling is: from 0, see-through, to 1, solid.'),
            AIS: k('Alpha is shape', 'Whether the mask and opacity are shape (yes) or opacity (no).', { values: YES_NO }),
            TK: k('Text knockout', 'Whether overlapping glyphs knock each other out.', { values: YES_NO }),
        },
    },
    Info: {
        name: 'Document information',
        note: 'The document’s title, author, dates and the programs that made it (table 317). Newer files keep these in XMP metadata too.',
        any: k('', 'A key of the program’s own: the standard lets programs add any they like here.'),
        keys: {
            Title: k('Title', 'The document’s title.'),
            Author: k('Author', 'Who wrote it.'),
            Subject: k('Subject', 'What it’s about.'),
            Keywords: k('Keywords', 'Keywords for it.'),
            Creator: k('Made in', 'The program it was written in, before it was made a PDF.'),
            Producer: k('Made by', 'The program that made the PDF.'),
            CreationDate: k('Created', 'When it was made.', { as: 'date' }),
            ModDate: k('Changed', 'When it was last changed.', { as: 'date' }),
            // Any other key is allowed (section 14.3.3): programs keep their own settings here.
            Trapped: k('Trapped', 'Whether it’s been adjusted for colors printing slightly out of place (trapping).', { values: { True: 'Yes', False: 'No', Unknown: 'Not known' } }),
        },
    },
    Encrypt: {
        name: 'Encryption',
        note: 'How the file’s strings and streams are encrypted, and how the key is made from passwords (tables 20, 21 and 25).',
        keys: {
            Filter: k('Security handler', 'Which security handler encrypts it: Standard, with passwords, or one with certificates.', {
                values: { Standard: 'Standard (passwords)', 'Adobe.PubSec': 'Certificates (public key)' },
            }),
            SubFilter: k('Format', 'Which format the security handler’s data is in.'),
            V: k('Algorithm', 'How it’s encrypted.', {
                values: { 0: 'Not documented', 1: 'RC4, 40-bit key', 2: 'RC4, a longer key', 3: 'Not documented', 4: 'Crypt filters (RC4 or AES-128)', 5: 'AES-256 (PDF 2.0)' },
            }),
            Length: k('Key length', 'How long the key is.', { unit: 'bits' }),
            CF: k('Crypt filters', 'The crypt filters, by name: how each encrypts (RC4 or AES).', { leads: 'CryptFilters' }),
            StmF: k('Crypt filter for streams', 'Which crypt filter streams are encrypted with.'),
            StrF: k('Crypt filter for strings', 'Which crypt filter strings are encrypted with.'),
            EFF: k('Crypt filter for attached files', 'Which crypt filter attached files are encrypted with.'),
            R: k('Revision', 'The standard handler’s revision, which says how passwords make the key: 2, 3, 4, or 6 for AES-256.'),
            O: k('Owner password check', 'Made from the owner’s password (and the user’s): it checks the owner password.', { as: 'bytes' }),
            U: k('User password check', 'Made from the user’s password: it checks the user password. A file that opens without asking has an empty user password.', { as: 'bytes' }),
            OE: k('Owner key', 'The file’s key, encrypted with the owner password (revision 6).', { as: 'bytes' }),
            UE: k('User key', 'The file’s key, encrypted with the user password (revision 6).', { as: 'bytes' }),
            P: k('Permissions', 'What someone who opens it with the user password may do, one bit each. Only readers that choose to respect it do.', { as: 'perms' }),
            Perms: k('Permissions, encrypted', '/P encrypted with the file’s key, so a changed /P can be noticed (revision 6).', { as: 'bytes' }),
            EncryptMetadata: k('Encrypts metadata', 'Whether the XMP metadata is encrypted too.', { values: YES_NO }),
            Recipients: k('Recipients', 'Who can open it, for the certificate handler: CMS data for each.'),
        },
    },
    Filespec: {
        name: 'File specification',
        note: 'A file: its name, and the file itself when it’s attached (table 44).',
        keys: {
            FS: k('File system', 'The file system the name is in: URL for a web address.'),
            F: k('File name', 'The file’s name, as the program that wrote it spelled it.'),
            UF: k('File name (Unicode)', 'The file’s name, in Unicode.'),
            DOS: k('File name for DOS', 'The file’s name on DOS. Obsolete.'),
            Mac: k('File name for Mac OS', 'The file’s name on Mac OS. Obsolete.'),
            Unix: k('File name for Unix', 'The file’s name on Unix. Obsolete.'),
            ID: k('File identifiers', 'The file’s identifiers, to check it’s the right one.'),
            V: k('Changes', 'Whether the file changes often, so it shouldn’t be cached.', { values: YES_NO }),
            EF: k('Attached file', 'The file itself, attached to the document.', { leads: 'EF' }),
            RF: k('Related files', 'Files related to the attached one, such as a Mac resource fork.'),
            Desc: k('Description', 'What the file is, in words.'),
            CI: k('Collection item', 'Its details in a portfolio.'),
            AFRelationship: k('Relationship', 'How the file relates to the document (PDF/A-3).', {
                values: {
                    Source: 'The document was made from it',
                    Data: 'Data the document shows',
                    Alternative: 'Another version of the document',
                    Supplement: 'More on the document',
                    EncryptedPayload: 'The document, encrypted',
                    FormData: 'Data from the form',
                    Schema: 'A schema',
                    Unspecified: 'Not said',
                },
            }),
        },
    },
    EF: {
        name: 'Attached files',
        note: 'The attached file, by which of the file specification’s names it goes with (table 44).',
        keys: {
            F: k('File', 'The attached file’s data.', { leads: 'EmbeddedFile' }),
            UF: k('File (Unicode name)', 'The attached file’s data, for its Unicode name.', { leads: 'EmbeddedFile' }),
            DOS: k('File (DOS name)', 'The attached file’s data, for its DOS name.', { leads: 'EmbeddedFile' }),
            Mac: k('File (Mac OS name)', 'The attached file’s data, for its Mac OS name.', { leads: 'EmbeddedFile' }),
            Unix: k('File (Unix name)', 'The attached file’s data, for its Unix name.', { leads: 'EmbeddedFile' }),
        },
    },
    EmbeddedFile: {
        name: 'Attached file',
        note: 'A file attached to the document (table 45).',
        keys: {
            Subtype: k('Media type', 'What kind of file it is, as a MIME type with its slash written #2F (text#2Fplain).'),
            Params: k('Details', 'Its size, dates and checksum.', { leads: 'FileParams' }),
        },
        data: 'The attached file’s contents. Under Contents, to open or save.',
    },
    FileParams: {
        name: 'Attached file’s details',
        note: 'An attached file’s size, dates and checksum (table 46).',
        keys: {
            Size: k('Size', 'How big the file is, uncompressed.', { unit: 'bytes' }),
            CreationDate: k('Created', 'When the file was made.', { as: 'date' }),
            ModDate: k('Changed', 'When the file was last changed.', { as: 'date' }),
            Mac: k('Mac OS details', 'Its Mac OS type, creator and resource fork.'),
            CheckSum: k('Checksum', 'An MD5 hash of the file’s bytes, to check it’s whole.', { as: 'bytes' }),
        },
    },
    Names: {
        name: 'Names',
        note: 'Things the document refers to by name, each in a name tree (table 31).',
        keys: {
            Dests: k('Named places', 'Places in the document, by name.', { leads: 'DestsTree' }),
            AP: k('Appearances', 'Appearance streams, by name.', { leads: 'NameTree' }),
            JavaScript: k('Scripts', 'Document-level JavaScript, by name: run when the document opens.', { leads: 'JavaScriptTree' }),
            Pages: k('Named pages', 'Pages, by name.', { leads: 'NameTree' }),
            Templates: k('Templates', 'Pages to make new pages from, by name.', { leads: 'NameTree' }),
            IDS: k('Web capture IDs', 'Web capture content, by digital identifier.', { leads: 'NameTree' }),
            URLS: k('Web capture addresses', 'Web capture content, by web address.', { leads: 'NameTree' }),
            EmbeddedFiles: k('Attached files', 'Files attached to the document, by name.', { leads: 'EmbeddedFilesTree' }),
            AlternatePresentations: k('Slide shows', 'Alternate presentations, such as slide shows, by name.', { leads: 'NameTree' }),
            Renditions: k('Media', 'Media to play, by name.', { leads: 'NameTree' }),
        },
    },
    NameTree: nameTree('Name tree', undefined, 'NameTree'),
    JavaScriptTree: nameTree('Scripts', 'Action', 'JavaScriptTree'),
    EmbeddedFilesTree: nameTree('Attached files', 'Filespec', 'EmbeddedFilesTree'),
    Outlines: {
        name: 'Bookmarks',
        note: 'The root of the bookmarks: the first and last at the top level (table 152).',
        keys: {
            First: k('First bookmark', 'The first bookmark at the top level.', { leads: 'OutlineItem' }),
            Last: k('Last bookmark', 'The last bookmark at the top level.', { leads: 'OutlineItem' }),
            Count: k('Open bookmarks', 'How many bookmarks show when all those open are opened.'),
        },
    },
    OutlineItem: {
        name: 'Bookmark',
        note: 'A bookmark: its text, where it goes, and the bookmarks around and under it (table 153).',
        keys: {
            Title: k('Title', 'The bookmark’s text.'),
            Parent: k('Parent', 'The bookmark it’s under, or the bookmarks’ root.'),
            Prev: k('Previous bookmark', 'The bookmark before it, at the same level.', { leads: 'OutlineItem' }),
            Next: k('Next bookmark', 'The bookmark after it, at the same level.', { leads: 'OutlineItem' }),
            First: k('First bookmark under it', 'The first of the bookmarks under it.', { leads: 'OutlineItem' }),
            Last: k('Last bookmark under it', 'The last of the bookmarks under it.', { leads: 'OutlineItem' }),
            Count: k('Bookmarks under it', 'How many bookmarks under it show; negative when it’s closed (as many as would show if it were opened).'),
            Dest: k('Goes to', 'The place it goes to: a page and how to show it, or a name for one.', { as: 'dest' }),
            A: k('Action', 'The action run when it’s clicked.', { leads: 'Action' }),
            SE: k('Structure element', 'The structure element it’s for.'),
            C: k('Color', 'Its text’s color, as red, green and blue from 0 to 1.'),
            F: k('Style', 'Its text’s style.', { values: { 0: 'Plain', 1: 'Italic', 2: 'Bold', 3: 'Bold italic' } }),
        },
    },
    Action: {
        name: 'Action',
        note: 'Something a reader does: go somewhere, open something, run a script (tables 193 to 217).',
        keys: {
            S: k('Action type', 'What kind of action it is.', { values: ACTION_TYPES }),
            Next: k('Then', 'Actions run after this one.', { leads: 'Action', items: 'Action' }),
            // Only actions that open a file have /NewWindow (GoToR, GoToE, Launch), but programs write it on GoTo actions too; readers ignore it there.
            NewWindow: k('In a new window', 'Whether what it opens opens in a new window. Only actions that open a file use it; on others, it does nothing.', { values: YES_NO }),
        },
        by: { key: 'S', kinds: ACTION_KEYS },
    },
    DocAA: {
        name: 'Actions on events',
        note: 'Actions run when something happens to the document (table 197).',
        keys: { WC: AA('before it closes'), WS: AA('before it’s saved'), DS: AA('after it’s saved'), WP: AA('before it’s printed'), DP: AA('after it’s printed') },
    },
    PageAA: { name: 'Actions on events', note: 'Actions run when the page opens and closes (table 195).', keys: { O: AA('when the page opens'), C: AA('when the page closes') } },
    AnnotAA: {
        name: 'Actions on events',
        note: 'Actions run when something happens to an annotation or a form field (tables 194 and 196).',
        keys: {
            E: AA('when the pointer moves onto it'),
            X: AA('when the pointer leaves it'),
            D: AA('when the mouse button is pressed on it'),
            U: AA('when the mouse button is released on it'),
            Fo: AA('when it gets the focus'),
            Bl: AA('when it loses the focus'),
            PO: AA('when its page opens'),
            PC: AA('when its page closes'),
            PV: AA('when its page comes into view'),
            PI: AA('when its page goes out of view'),
            K: k('Action as someone types', 'The action run as someone types in the field, to check or change what’s typed.', { leads: 'Action' }),
            F: k('Action to format', 'The action run before the field’s value is shown, to format it.', { leads: 'Action' }),
            V: k('Action to check', 'The action run when the field’s value changes, to check it.', { leads: 'Action' }),
            C: k('Action to calculate', 'The action run when another field changes, to work out this one’s value.', { leads: 'Action' }),
        },
    },
    Annot: {
        name: 'Annotation',
        note: 'Something on a page besides its content: a link, a note, a form field, a stamp (table 168).',
        keys: {
            Subtype: k('Annotation type', 'What kind of annotation it is.', { values: ANNOTATION_TYPES }),
            Rect: k('Place', 'Where it is on the page: left, bottom, right and top, in points (1/72 inch).', { as: 'rect' }),
            Contents: k('Text', 'Its text, or what it is in words when it shows none.'),
            P: k('Page', 'The page it’s on.', { leads: 'Page' }),
            NM: k('Name', 'A name for it, unique on its page.'),
            M: k('Changed', 'When it was last changed.', { as: 'date' }),
            F: k('Flags', 'How it’s shown, one bit each: hidden, printed, not zoomed or turned, read-only, locked.', { as: 'annotFlags' }),
            AP: k('Appearance', 'How it looks: content streams to draw for its normal, rolled-over and pressed states.', { leads: 'Appearance' }),
            AS: k('Appearance state', 'Which of its appearances shows, such as a check box’s on or off.'),
            Border: k('Border', 'Its border: the corners’ radii and its width (0 for none).'),
            C: k('Color', 'Its color, as one (gray), three (RGB) or four (CMYK) numbers from 0 to 1.'),
            StructParent: k('Structure key', 'Where it is in the structure tree’s lookup.'),
            OC: k('Layer', 'The layer it’s in.'),
            AA: k('Actions on events', 'Actions run when the pointer or focus comes and goes, or its page opens and closes.', { leads: 'AnnotAA' }),
            T: k('Author', 'Who made it: the title of its pop-up.'),
            Popup: k('Pop-up', 'The pop-up its text shows in.', { leads: 'Annot' }),
            CA: k('Opacity', 'How opaque it is: from 0, see-through, to 1, solid.'),
            RC: k('Rich text', 'Its text, as rich text (XHTML).'),
            CreationDate: k('Created', 'When it was made.', { as: 'date' }),
            IRT: k('In reply to', 'The annotation it replies to.', { leads: 'Annot' }),
            Subj: k('Subject', 'What it’s about.'),
            RT: k('Reply type', 'How it relates to the one it replies to.', { values: { R: 'A reply', Group: 'Grouped with it' } }),
            IT: k('Intent', 'What it’s for, within its type.'),
            ExData: k('External data', 'Data it goes with, such as a 3D model’s markup.'),
            BS: k('Border style', 'Its border’s width and style: solid, dashed, beveled, inset or underlined.'),
        },
        by: {
            key: 'Subtype',
            kinds: {
                Link: {
                    A: k('Action', 'The action run when it’s clicked.', { leads: 'Action' }),
                    Dest: k('Goes to', 'The place it goes to when clicked: a page and how to show it, or a name for one.', { as: 'dest' }),
                    H: k('Highlight', 'How it looks while it’s clicked.', { values: { N: 'Not at all', I: 'Its colors inverted', O: 'Its border inverted', P: 'Pushed in' } }),
                    PA: k('Web address action', 'The web address action it stands for, when it was made from one.', { leads: 'Action' }),
                    QuadPoints: k('Areas', 'The areas that can be clicked, as four corners each.'),
                },
                Widget: {
                    H: k('Highlight', 'How it looks while it’s clicked.', { values: { N: 'Not at all', I: 'Its colors inverted', O: 'Its border inverted', P: 'Pushed in', T: 'Toggled' } }),
                    MK: k('Look', 'How the field draws itself: its colors, caption and icon.'),
                    A: k('Action', 'The action run when it’s clicked.', { leads: 'Action' }),
                    Parent: k('Field', 'The field it’s the widget of: where that field shows on a page.', { leads: 'Field' }),
                },
                Screen: {
                    MK: k('Look', 'How it draws itself.'),
                    A: k('Action', 'The action run when it’s clicked.', { leads: 'Action' }),
                },
                FileAttachment: {
                    FS: k('File', 'The attached file.', { leads: 'Filespec' }),
                    Name: k('Icon', 'The icon it shows as.', {
                        values: { GraphPushPin: 'A graph with a pushpin', PaperclipTag: 'A paperclip with a tag', Paperclip: 'A paperclip', PushPin: 'A pushpin', Tag: 'A tag' },
                    }),
                },
                Text: {
                    Open: k('Open', 'Whether its pop-up starts open.', { values: YES_NO }),
                    Name: k('Icon', 'The icon it shows as: Comment, Key, Note, Help, NewParagraph, Paragraph or Insert.'),
                    State: k('State', 'Its review state.'),
                    StateModel: k('State model', 'What kind of state it has.'),
                },
                Popup: {
                    Parent: k('Annotation', 'The annotation it’s the pop-up of.', { leads: 'Annot' }),
                    Open: k('Open', 'Whether it starts open.', { values: YES_NO }),
                },
            },
        },
        also: ['Field'],
    },
    AcroForm: {
        name: 'Form',
        note: 'The document’s interactive form: its fields, and the defaults they share (table 218).',
        keys: {
            Fields: k('Fields', 'The form’s top-level fields.', { items: 'Field' }),
            NeedAppearances: k('Draw fields', 'Whether the reader should draw the fields’ looks itself, rather than use the ones stored.', { values: YES_NO }),
            SigFlags: k('Signature flags', 'Whether it has signatures, and whether it may only be added to, one bit each.', { as: 'sigFlags' }),
            CO: k('Calculation order', 'The fields whose values are worked out, in the order to do it.', { items: 'Field' }),
            DR: k('Default resources', 'Fonts and other resources the fields’ looks draw with.', { leads: 'Resources' }),
            DA: k('Default look', 'How fields’ text is shown, unless they say: a font, size and color, as content operators.'),
            Q: k('Alignment', 'Where fields’ text sits, unless they say.', { values: { 0: 'Left', 1: 'Center', 2: 'Right' } }),
            XFA: k('XFA form', 'An XFA form: XML that describes the form, and may hold JavaScript. Acrobat draws a dynamic one in place of the pages.'),
        },
    },
    Field: {
        name: 'Form field',
        note: 'A form field: its name, type and value, and where it shows (tables 220 to 232).',
        keys: FIELD_KEYS,
        by: { key: 'FT', kinds: { Sig: { V: k('Signature', 'The signature it holds.', { leads: 'Sig' }) } } },
        also: ['Annot'],
    },
    Sig: {
        name: 'Signature',
        note: 'A digital signature: who signed, when, and which bytes it covers (table 252).',
        keys: {
            Type: k('Type', 'What kind of dictionary this is.', { values: { Sig: 'A signature', DocTimeStamp: 'A timestamp' } }),
            Filter: k('Signature handler', 'The program that made it: Adobe.PPKLite is the usual one.'),
            SubFilter: k('Format', 'What format the signature is in.', {
                values: {
                    'adbe.pkcs7.detached': 'PKCS #7, detached',
                    'adbe.pkcs7.sha1': 'PKCS #7 of a SHA-1 hash',
                    'adbe.x509.rsa_sha1': 'RSA, with the certificate in /Cert',
                    'ETSI.CAdES.detached': 'CAdES, detached (PAdES)',
                    'ETSI.RFC3161': 'An RFC 3161 timestamp',
                },
            }),
            Contents: k('Signature', 'The signature itself: PKCS #7 (CMS) data, in hex, over the bytes /ByteRange names. Under Contents, as a file.', { as: 'bytes' }),
            Cert: k('Certificates', 'The signer’s certificate, and those up its chain.'),
            ByteRange: k('Signed bytes', 'Which bytes it signs: a start and a length, twice, around the signature’s own /Contents. Bytes after the second range were added after signing.'),
            Reference: k('References', 'What it limits: permissions on changes (DocMDP), or locked fields.'),
            Changes: k('Changes', 'How many pages, fields and so on were changed since the last signature.'),
            Name: k('Signer', 'Who signed, by name.'),
            M: k('Signed', 'When it was signed, as the signer’s computer had it.', { as: 'date' }),
            Location: k('Where', 'Where it was signed.'),
            Reason: k('Reason', 'Why it was signed.'),
            ContactInfo: k('Contact', 'How to reach the signer.'),
            R: k('Handler version', 'The version of the handler that signed it.'),
            V: k('Version', 'The version of this dictionary’s format.'),
            Prop_Build: k('Built with', 'The software that made the signature.'),
            Prop_AuthTime: k('Signed in for', 'How many seconds since the signer last signed in to the handler.'),
            Prop_AuthType: k('Signed in by', 'How the signer was checked: PIN, password or fingerprint.'),
        },
    },
    Linearization: {
        name: 'Linearization',
        note: 'It’s linearized: laid out so its first page can show before the rest arrives (Annex F, table F.1).',
        keys: {
            Linearized: k('Version', 'The version of the linearized layout.'),
            L: k('File length', 'How long the file was when it was linearized. Not the length now: it was changed after.', { unit: 'bytes' }),
            H: k('Hint stream', 'Where the hint tables are, and how long they are (twice, when there are two).'),
            O: k('First page', 'The first page’s object number.'),
            E: k('End of first page', 'Where the first page’s objects end.', { as: 'offset' }),
            N: k('Pages', 'How many pages it has.', { unit: 'pages' }),
            T: k('Main cross-reference table', 'Where the first entry of the main cross-reference table is.', { as: 'offset' }),
            P: k('First page number', 'Which page is shown first, counting from 0.'),
        },
    },
    ViewerPreferences: {
        name: 'Viewer preferences',
        note: 'How the reader’s window should look while it shows the document (table 150).',
        keys: {
            HideToolbar: k('Hide toolbar', 'Whether the reader’s toolbars are hidden.', { values: YES_NO }),
            HideMenubar: k('Hide menus', 'Whether the reader’s menu bar is hidden.', { values: YES_NO }),
            HideWindowUI: k('Hide window controls', 'Whether scroll bars and navigation controls are hidden.', { values: YES_NO }),
            FitWindow: k('Fit window', 'Whether the window is sized to the first page.', { values: YES_NO }),
            CenterWindow: k('Center window', 'Whether the window is put in the middle of the screen.', { values: YES_NO }),
            DisplayDocTitle: k('Show title', 'Whether the window shows the document’s title, not its file name.', { values: YES_NO }),
            NonFullScreenPageMode: k('After full screen', 'What shows beside the pages after leaving full screen.', {
                values: { UseNone: 'Just the pages', UseOutlines: 'The bookmarks', UseThumbs: 'Thumbnails', UseOC: 'The layers' },
            }),
            Direction: k('Reading order', 'Which way its text reads, to lay pages side by side.', { values: { L2R: 'Left to right', R2L: 'Right to left' } }),
            ViewArea: k('Area shown', 'Which of the page’s boxes is shown.'),
            ViewClip: k('Area clipped to on screen', 'Which of the page’s boxes is clipped to on screen.'),
            PrintArea: k('Area printed', 'Which of the page’s boxes is printed.'),
            PrintClip: k('Area clipped to when printed', 'Which of the page’s boxes is clipped to when printed.'),
            PrintScaling: k('Print scaling', 'How the print dialog starts out scaling pages.', { values: { None: 'Actual size', AppDefault: 'As the reader usually does' } }),
            Duplex: k('Two-sided', 'How the print dialog starts out printing on paper’s sides.', {
                values: { Simplex: 'One-sided', DuplexFlipShortEdge: 'Two-sided, flipped on the short edge', DuplexFlipLongEdge: 'Two-sided, flipped on the long edge' },
            }),
            PickTrayByPDFSize: k('Tray by page size', 'Whether the printer’s paper tray is picked by the page size.', { values: YES_NO }),
            PrintPageRange: k('Pages to print', 'The pages the print dialog starts out with: first and last, for each range.'),
            NumCopies: k('Copies', 'How many copies the print dialog starts out with.'),
        },
    },
    MarkInfo: {
        name: 'Tagging',
        note: 'Whether it’s a tagged PDF (table 321).',
        keys: {
            Marked: k('Tagged', 'Whether it’s a tagged PDF.', { values: YES_NO }),
            UserProperties: k('User properties', 'Whether it has user properties.', { values: YES_NO }),
            Suspects: k('Suspects', 'Whether its tags may be wrong.', { values: YES_NO }),
        },
    },
    Metadata: {
        name: 'XMP metadata',
        note: 'Metadata, as XMP: XML in an xpacket (section 14.3.2).',
        keys: { Subtype: k('Format', 'What the metadata is in.', { values: { XML: 'XML' } }) },
        data: 'The metadata, as XMP: XML, usually uncompressed so other programs can find it.',
    },
    Appearance: {
        name: 'Appearance',
        note: 'How an annotation looks: a form to draw for each state the mouse can put it in (table 168, section 12.5.5).',
        keys: {
            N: k('Normal look', 'What it draws normally: a form, or a form for each of its states (a check box’s on and off).', { leads: 'Form' }),
            R: k('Rolled-over look', 'What it draws while the pointer is over it.', { leads: 'Form' }),
            D: k('Pressed look', 'What it draws while the mouse button is pressed on it.', { leads: 'Form' }),
        },
    },
    LookStates: {
        name: 'Looks by state',
        note: 'A form for each state of an annotation, by the state’s name (section 12.5.5).',
        keys: {},
        any: k('', 'Its look in this state: /Off, or the name its on state goes by.', { leads: 'Form' }),
    },
    Dest: {
        name: 'Named place',
        note: 'A place in the document, as a name tree or the catalog’s /Dests gives it (section 12.3.2.3).',
        keys: { D: k('Goes to', 'The place: a page and how to show it.', { as: 'dest' }) },
    },
    DestsMap: {
        name: 'Named places',
        note: 'Places in the document, by name: the catalog’s /Dests, from PDF 1.1 (section 12.3.2.3).',
        keys: {},
        any: k('', 'A place, under its name.', { leads: 'Dest', as: 'dest' }),
    },
    DestsTree: nameTree('Named places', 'Dest', 'DestsTree'),
    ColorSpaceMap: {
        name: 'Color spaces',
        note: 'Color spaces, by the names the content picks them by (table 33).',
        keys: {},
        any: k('', 'A color space, under the name the content picks it by (with cs and CS).'),
    },
    PatternMap: {
        name: 'Patterns',
        note: 'Patterns, by the names the content paints with (table 33).',
        keys: {},
        any: k('', 'A pattern, under the name the content paints with.', { leads: 'Pattern' }),
    },
    ShadingMap: {
        name: 'Shadings',
        note: 'Shadings, by the names the content paints them by (table 33).',
        keys: {},
        any: k('', 'A shading, under the name the content paints it by (with sh).', { leads: 'Shading' }),
    },
    Pattern: {
        name: 'Pattern',
        note: 'A pattern to paint with: a tile repeated, or a shading (tables 75 and 76).',
        keys: {
            PatternType: k('Pattern type', 'What kind of pattern it is.', { values: { 1: 'A tile, repeated', 2: 'A shading' } }),
            PaintType: k('Paint type', 'Whether the tile has its own colors (1) or is painted in one given when it’s used (2).'),
            TilingType: k('Tiling type', 'How the tiles are spaced against the device’s pixels.'),
            BBox: k('Tile bounds', 'The tile’s box, in its own space.', { as: 'rect' }),
            XStep: k('Across', 'How far apart tiles are across.'),
            YStep: k('Down', 'How far apart tiles are up and down.'),
            Resources: k('Resources', 'What the tile’s content draws with.', { leads: 'Resources' }),
            Matrix: k('Matrix', 'How the pattern’s space maps to the page’s.'),
            Shading: k('Shading', 'The shading it paints with.', { leads: 'Shading' }),
            ExtGState: k('Graphics state', 'Graphics settings to paint it with.', { leads: 'ExtGState' }),
        },
        data: 'The tile’s drawing instructions.',
    },
    Shading: {
        name: 'Shading',
        note: 'A smooth change of color: along a line, between circles, or across a mesh (tables 78 to 84).',
        keys: {
            ShadingType: k('Shading type', 'What kind of shading it is.', {
                values: {
                    1: 'By a function of x and y',
                    2: 'Along a line (axial)',
                    3: 'Between two circles (radial)',
                    4: 'Triangles, free-form',
                    5: 'Triangles, in a lattice',
                    6: 'Coons patches',
                    7: 'Tensor-product patches',
                },
            }),
            ColorSpace: k('Color space', 'What its colors are in.', { values: COLOR_SPACES }),
            Background: k('Background', 'The color outside it, when it’s painted as a pattern.'),
            BBox: k('Bounds', 'Where it’s painted, in its own space.', { as: 'rect' }),
            AntiAlias: k('Smoothed', 'Whether its edges are smoothed.', { values: YES_NO }),
            Coords: k('Coordinates', 'Where it runs: from one point to another, or from one circle (center and radius) to another.'),
            Domain: k('Domain', 'The range of the values its function is given.'),
            Function: k('Function', 'What color each point gets: a function, or one for each color component.', { leads: 'Function', items: 'Function' }),
            Extend: k('Extended', 'Whether it carries on past its start and its end.'),
            Matrix: k('Matrix', 'How its space maps to the space it’s painted in.'),
            BitsPerCoordinate: k('Bits per coordinate', 'How many bits each coordinate of the mesh takes.', { unit: 'bits' }),
            BitsPerComponent: k('Bits per component', 'How many bits each color component of the mesh takes.', { unit: 'bits' }),
            BitsPerFlag: k('Bits per flag', 'How many bits each edge flag of the mesh takes.', { unit: 'bits' }),
            VerticesPerRow: k('Vertices per row', 'How many vertices each row of the lattice has.'),
            Decode: k('Decode', 'How the mesh’s numbers map to coordinates and colors.'),
        },
        data: 'The mesh: its points and colors, packed in bits.',
    },
    Function: {
        name: 'Function',
        note: 'Numbers in, numbers out: how a shading or color space works out colors (tables 38 to 41).',
        keys: {
            FunctionType: k('Function type', 'What kind of function it is.', {
                values: { 0: 'Sampled: a table of values', 2: 'Exponential', 3: 'Stitched from other functions', 4: 'A PostScript calculator' },
            }),
            Domain: k('Domain', 'The range of each input, as a minimum and a maximum.'),
            Range: k('Range', 'The range of each output, as a minimum and a maximum.'),
            Size: k('Samples', 'How many samples the table has along each input.'),
            BitsPerSample: k('Bits per sample', 'How many bits each sample takes.', { unit: 'bits' }),
            Order: k('Interpolation', 'How samples are interpolated: 1 linear, 3 cubic.'),
            Encode: k('Encode', 'How inputs map to places in the table, or to the functions stitched.'),
            Decode: k('Decode', 'How samples map to outputs.'),
            C0: k('Start', 'The output at 0.'),
            C1: k('End', 'The output at 1.'),
            N: k('Exponent', 'The exponent from start to end: 1 for a straight line.'),
            Functions: k('Functions', 'The functions stitched together.', { items: 'Function' }),
            Bounds: k('Bounds', 'Where each stitched function gives way to the next.'),
        },
        data: 'The samples (a sampled function) or the PostScript calculator code.',
    },
    Mask: {
        name: 'Soft mask',
        note: 'How opaque what’s drawn is, worked out from a group’s colors or its opacity (table 144).',
        keys: {
            S: k('Mask type', 'What the mask is made from.', { values: { Alpha: 'The group’s opacity', Luminosity: 'The group’s brightness' } }),
            G: k('Group', 'The transparency group the mask is made from.', { leads: 'Form' }),
            BC: k('Backdrop', 'The color the group is drawn on, for a luminosity mask.'),
            TR: k('Transfer function', 'How the mask’s values are adjusted.'),
        },
    },
    CharProcs: {
        name: 'Glyph procedures',
        note: 'The content stream that draws each glyph of a Type 3 font, by the glyph’s name (table 112).',
        keys: {},
        any: k('', 'What draws this glyph, under its name.', { leads: 'GlyphProc' }),
    },
    GlyphProc: {
        name: 'Glyph procedure',
        note: 'What draws one glyph of a Type 3 font (section 9.6.5).',
        keys: {},
        data: 'Drawing instructions for the glyph, which start with its width (d0 or d1).',
    },
    CIDSet: { name: 'CID set', note: 'Which CIDs a subset has (table 124).', keys: {}, data: 'A bit for each CID, from CID 0, highest bit first: 1 when the subset has the CID’s glyph.' },
    ICCProfile: {
        name: 'ICC profile',
        note: 'An ICC color profile, for an ICCBased color space (table 66).',
        keys: {
            N: k('Components', 'How many color components the profile has: 1 (gray), 3 (RGB or Lab) or 4 (CMYK).'),
            Alternate: k('Alternate', 'The color space to use when the profile can’t be.', { values: COLOR_SPACES }),
            Range: k('Range', 'The range of each component, as a minimum and a maximum.'),
        },
        data: 'The ICC profile itself.',
    },
    OutputIntent: {
        name: 'Output intent',
        note: 'The color conditions the document is made to be printed or shown in (table 365).',
        keys: {
            S: k('Standard', 'Which standard it’s for.', { values: { GTS_PDFX: 'PDF/X', GTS_PDFA1: 'PDF/A', ISO_PDFE1: 'PDF/E' } }),
            OutputCondition: k('Condition', 'The output condition, in words.'),
            OutputConditionIdentifier: k('Condition identifier', 'The output condition’s name in a registry.'),
            RegistryName: k('Registry', 'The registry the condition is in.'),
            Info: k('Details', 'More on the output condition.'),
            DestOutputProfile: k('Profile', 'The ICC profile for the condition.', { leads: 'ICCProfile' }),
        },
    },
    StructTreeRoot: {
        name: 'Structure tree',
        note: 'The root of the document’s logical structure: what each part of the content is (table 322).',
        keys: {
            K: k('Kids', 'The structure elements at the top.', { leads: 'StructElem', items: 'StructElem' }),
            IDTree: k('Elements by ID', 'Structure elements, by their IDs.'),
            ParentTree: k('Parent tree', 'For each piece of marked content, the structure element it’s part of.'),
            ParentTreeNextKey: k('Next key', 'The next number for the parent tree.'),
            RoleMap: k('Role map', 'What the document’s own structure types mean, as standard ones.'),
            ClassMap: k('Class map', 'Attributes shared by classes of elements.'),
        },
    },
    StructElem: {
        name: 'Structure element',
        note: 'A part of the document’s structure: a heading, a paragraph, a table, a figure (table 323).',
        keys: {
            S: k('Structure type', 'What it is: P (paragraph), H1 (heading), Table, Figure, or the document’s own type.'),
            P: k('Parent', 'The element it’s in.'),
            ID: k('ID', 'Its identifier.'),
            Pg: k('Page', 'The page its content is on.', { leads: 'Page' }),
            K: k('Kids', 'What’s in it: elements, or marked content on the page by number.', { leads: 'StructElem', items: 'StructElem' }),
            A: k('Attributes', 'How it’s laid out or what it holds.'),
            C: k('Class', 'The attribute classes it belongs to.'),
            R: k('Revision', 'How many times it’s been changed.'),
            T: k('Title', 'Its title.'),
            Lang: k('Language', 'The language of its text.'),
            Alt: k('Alternate text', 'What it is, in words, for people who can’t see it (a figure’s description).'),
            E: k('Expansion', 'What an abbreviation in it stands for.'),
            ActualText: k('Actual text', 'The text it stands for, in place of its content.'),
        },
    },
    MCR: {
        name: 'Marked-content reference',
        note: 'Marked content that’s part of a structure element, on a page or in a form (table 324).',
        keys: {
            Pg: k('Page', 'The page the content is on.', { leads: 'Page' }),
            Stm: k('Stream', 'The content stream it’s in, when that’s not the page’s.'),
            StmOwn: k('Stream’s owner', 'What the stream belongs to.'),
            MCID: k('Marked-content ID', 'Which marked content: the number its BDC operator gives as /MCID.'),
        },
    },
    OBJR: {
        name: 'Object reference',
        note: 'An object (an annotation or a form) that’s part of a structure element (table 325).',
        keys: { Pg: k('Page', 'The page it’s on.', { leads: 'Page' }), Obj: k('Object', 'The object.') },
    },
    CryptFilters: {
        name: 'Crypt filters',
        note: 'The crypt filters, by the names /StmF, /StrF and /EFF pick them by (table 20).',
        keys: {},
        any: k('', 'A crypt filter, under its name.', { leads: 'CryptFilter' }),
    },
    CryptFilter: {
        name: 'Crypt filter',
        note: 'How strings and streams are encrypted (table 25).',
        keys: {
            CFM: k('Method', 'How it encrypts.', { values: { None: 'Not at all', V2: 'RC4', AESV2: 'AES-128', AESV3: 'AES-256' } }),
            AuthEvent: k('Asks when', 'When the reader asks for the password.', { values: { DocOpen: 'When the document opens', EFOpen: 'When an attached file is opened' } }),
            Length: k('Key length', 'How long the key is, in bytes (or, in some files, bits).'),
        },
    },
    CalColor: {
        name: 'Calibrated color space',
        note: 'A color space defined by its white point and its response, for CalGray, CalRGB and Lab (tables 63 to 65).',
        keys: {
            WhitePoint: k('White point', 'The white of the space, as CIE X, Y and Z (Y is 1).'),
            BlackPoint: k('Black point', 'The black of the space, as CIE X, Y and Z.'),
            Gamma: k('Gamma', 'The gamma of each component.'),
            Matrix: k('Matrix', 'How the components map to CIE X, Y and Z.'),
            Range: k('Range', 'The range of a* and b*.'),
        },
    },
    FontStyle: {
        name: 'Font style',
        note: 'A font’s style, for a CID font’s descriptor (table 125).',
        keys: { Panose: k('Panose', 'A 12-byte Panose classification: the font’s family class, then ten numbers for how it looks.', { as: 'bytes' }) },
    },
    Script: { name: 'Script', note: 'JavaScript an action runs (table 217).', keys: {}, data: 'The JavaScript, as text.' },
    Group: {
        name: 'Group',
        note: 'How a page’s or form’s content is grouped for blending (tables 96 and 147).',
        keys: {
            S: k('Group type', 'What kind of group it is.', { values: { Transparency: 'A transparency group' } }),
            CS: k('Color space', 'The color space it’s blended in.', { values: COLOR_SPACES }),
            I: k('Isolated', 'Whether it’s blended on its own, apart from what’s under it.', { values: YES_NO }),
            K: k('Knockout', 'Whether what’s in it knocks out what’s in it under it.', { values: YES_NO }),
        },
    },
    DecodeParms: { name: 'Filter settings', note: 'Settings for a stream’s filter (tables 8, 11, 13 and 14).', keys: DECODE_PARMS },
};

function nameTree(name: string, leads: string | undefined, self: string): DictKind {
    return {
        name,
        note: 'A node of a name tree: names in sorted order, and what each names, or more nodes below (table 36).',
        keys: {
            Kids: k('Kids', 'The nodes below this one.', { items: self }),
            Names: k('Names', 'Names and what each names, in pairs, sorted by name.', { items: leads, pairs: true }),
            Limits: k('Limits', 'The first and last names below this node, to find a name without looking in every node.'),
        },
    };
}

/** A dictionary's kind by what it says it is: its /Type, or keys only one kind has. */
function ownKind(d: Dict, isStream: boolean): string | undefined {
    const type = d.name('Type');
    const subtype = d.name('Subtype');
    switch (type) {
        case 'Catalog':
        case 'Pages':
        case 'Page':
        case 'Font':
        case 'FontDescriptor':
        case 'Encoding':
        case 'ExtGState':
        case 'Filespec':
        case 'EmbeddedFile':
        case 'Outlines':
        case 'Annot':
        case 'Action':
        case 'XRef':
        case 'ObjStm':
        case 'Metadata':
        case 'Group':
        case 'Sig':
        case 'Pattern':
        case 'Mask':
        case 'OutputIntent':
        case 'StructTreeRoot':
        case 'StructElem':
        case 'MCR':
        case 'OBJR':
            return type;
        case 'DocTimeStamp':
            return 'Sig';
        case 'XObject':
            return subtype === 'Image' ? 'Image' : subtype === 'Form' ? 'Form' : undefined;
    }
    if (d.has('Linearized')) return 'Linearization';
    if (d.has('ShadingType')) return 'Shading';
    if (d.has('FunctionType')) return 'Function';
    if (isStream && subtype === 'Image') return 'Image';
    if (isStream && subtype === 'Form') return 'Form';
    return undefined;
}

/** A dictionary's kind: what it says it is, or else what the key that leads to it says (`hint`), or else what its keys suggest. */
export function dictKind(d: Dict, isStream: boolean, hint?: string): string | undefined {
    const own = ownKind(d, isStream);
    if (own) return own;
    if (hint && DICTS[hint]) return !isStream && DICTS[hint].asDict ? DICTS[hint].asDict : hint;
    if (!isStream && ACTION_TYPES[d.name('S') ?? '']) return 'Action';
    return undefined;
}

/** What a key means in a dictionary of `kind`. */
export function keyInfo(kind: string | undefined, d: Dict, key: string, isStream: boolean): KeyInfo | undefined {
    const look = (name: string | undefined): KeyInfo | undefined => {
        const dk = name ? DICTS[name] : undefined;
        if (!dk) return undefined;
        const by = dk.by ? dk.by.kinds[d.name(dk.by.key) ?? '']?.[key] : undefined;
        return by ?? dk.keys[key];
    };
    const dk = kind ? DICTS[kind] : undefined;
    const found = look(kind) ?? dk?.also?.map(look).find(Boolean) ?? (isStream ? STREAM_KEYS[key] : undefined) ?? ANY_KEYS[key];
    if (found) return found;
    return dk?.any ? { ...dk.any, name: `/${key}` } : undefined;
}

/** How many objects are followed when working out what each is, at most: each is visited once, or twice when a kind for it turns up later. */
const MAX_VISITS = 1_000_000;

/**
 * What each object is, where its own /Type doesn't say: by following references from the trailer, and taking each
 * object's kind from the first key that leads to it with one (the trailer's /Info leads to the document information,
 * a bookmark's /Next to another bookmark, a page's /Contents to its content stream).
 */
export function roles(trailer: Dict, current: Map<number, IndirectObject>): Map<number, string> {
    const out = new Map<number, string>();
    const seen = new Set<number>();
    const queue: [number, string | undefined][] = [];
    const visit = (v: Value, hint: string | undefined, items: string | undefined, depth: number) => {
        if (depth > 64) return;
        if (v instanceof Ref) {
            const o = current.get(v.num);
            if (!o) return;
            const known = out.has(v.num);
            if (seen.has(v.num) && (known || !(hint ?? items))) return;
            const d = o.value instanceof Stream ? o.value.dict : o.value instanceof Dict ? o.value : null;
            // An array reached by reference takes its items' kind from the key that leads to it (a page's /Annots 12 0 R).
            // An array is named for its items when they have a kind (a page's /Contents 9 0 R, an array of content streams), or else for the key.
            const plural = items && DICTS[`${items}s`] ? `${items}s` : undefined;
            if (!known && Array.isArray(o.value)) {
                if (plural ?? hint) out.set(v.num, (plural ?? hint)!);
            } else if (!known && hint) out.set(v.num, (d && dictKind(d, o.value instanceof Stream, hint)) ?? hint);
            seen.add(v.num);
            queue.push([v.num, Array.isArray(o.value) ? items : undefined]);
            return;
        }
        if (Array.isArray(v)) {
            const kinds = itemKinds(v, items);
            v.slice(0, 100_000).forEach((x, i) => visit(x, kinds(i), undefined, depth + 1));
            return;
        }
        const d = v instanceof Stream ? v.dict : v instanceof Dict ? v : null;
        if (!d) return;
        const kind = dictKind(d, v instanceof Stream, hint);
        for (const e of d.entries) {
            const info = keyInfo(kind, d, e.key, v instanceof Stream);
            visit(e.value, info?.leads, info?.items, depth + 1);
        }
    };
    visit(trailer, 'Trailer', undefined, 0);
    for (let i = 0; i < queue.length && i < MAX_VISITS; i++) {
        const [num, items] = queue[i];
        const o = current.get(num)!;
        visit(o.value, out.get(num), items, 0);
    }
    return out;
}

/**
 * The kind of each item of an array: `items` for every one, but in a color space written as an array, what its first
 * name says the rest are ([/ICCBased 5 0 R] is an ICC profile).
 */
export function itemKinds(v: Value[], items: string | undefined): (i: number) => string | undefined {
    const first = v[0];
    if (first instanceof Name && first.value === 'ICCBased') return (i) => (i === 1 ? 'ICCProfile' : undefined);
    if (first instanceof Name && ['CalGray', 'CalRGB', 'Lab'].includes(first.value)) return (i) => (i === 1 ? 'CalColor' : undefined);
    return () => items;
}
