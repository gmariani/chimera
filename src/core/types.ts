/**
 * The contract between the app and a file format. A format turns bytes into
 * plain data: a tree of labeled byte ranges (what each part of the file is),
 * the files stored inside it (if it's an archive), and a preview of what it
 * holds. Formats never render anything, so the same parser can sit behind any
 * UI, or be loaded at runtime from elsewhere. (Video is the one exception to
 * plain data: its preview decodes frames when asked.)
 */

/** A labeled range of bytes, like one row of a 010 Editor template. */
export interface Field {
    name: string;
    offset: number;
    length: number;
    /** The value as a person would read it. */
    value?: string;
    /** What the value means, or why it's there. */
    note?: string;
    /**
     * What the format's own specification calls it, when it names it: RTF's \\ansicpg, PE's e_lfanew. The Structure
     * view can name the file's parts this way, to follow the specification along.
     */
    term?: string;
    /** The value as the format stores it, in its own terms (1252, 0x80), shown with `term`; `value` when there's none. */
    raw?: string;
    /**
     * More about the value, each a name and what it is ("Dynamic", "yes"), shown with it in the details: what's worked
     * out from its parts, or said elsewhere in the file, that the value alone doesn't say.
     */
    facts?: [string, string][];
    /** What `value` is written in, when it's markup to highlight in the details: an XML packet, a piece of HTML. */
    language?: 'xml' | 'html';
    children?: Field[];
}

/** A file stored inside another one. */
export interface Entry {
    /** The real file name, when it's known. */
    name: string | null;
    /** A name to show and save under when the real one isn't known. */
    label: string;
    offset: number;
    size: number;
    data: Uint8Array;
    /** Extra columns for the contents table, e.g. a MIX entry's ID. */
    meta?: Record<string, string>;
    /**
     * What the file it's in says it is (a format's id), for data with no signature of its own to be told by: a program's
     * string table or dialog. It's tried first when the entry is opened, before what its bytes and name suggest.
     */
    format?: string;
}

/** What a dialog's control looks like, for drawing it. */
export type DialogControlKind = 'button' | 'default-button' | 'checkbox' | 'radio' | 'group' | 'edit' | 'text' | 'image' | 'frame' | 'rect' | 'line' | 'list' | 'combo' | 'scrollbar' | 'custom';

/** A control in a dialog: where it is (in dialog units), what it is, and what it says. */
export interface DialogControl {
    kind: DialogControlKind;
    x: number;
    y: number;
    width: number;
    height: number;
    text: string;
    id: number;
    /** Its window class, in words ("Button", or a registered class's name). */
    className: string;
    align?: 'left' | 'center' | 'right';
    /** Shown only once the program shows it. */
    hidden?: boolean;
    disabled?: boolean;
    /** The picture an image control shows, from the program's own resources, at its own size in pixels. */
    picture?: { width: number; height: number; rgba: Uint8Array };
}

/** Indexed-color pictures; the app supplies the palette unless the file carries one. */
export interface IndexedImage {
    width: number;
    height: number;
    /** One palette index per pixel, row by row. */
    pixels: Uint8Array;
}

/** Decoded sound, as a WAV file (or, with `mime`, another file the browser plays: MP3, Ogg). */
export interface AudioClip {
    wav: Uint8Array;
    mime?: string;
    sampleRate: number;
    channels: number;
    /** Bits per sample; 0 for codecs that have no such thing (Vorbis, Opus). */
    bits: number;
    seconds: number;
}

/**
 * One frame of video: palette indexes and the 768-byte 8-bit RGB palette in force for it, or (high-color movies) RGBA,
 * at the movie's size unless `width` and `height` say it's a smaller picture (a large movie, while it plays). `pixels`
 * and `rgba` must be new arrays of their own each time: they're handed over to the page, not copied, and so are gone
 * from the worker after.
 */
export type VideoFrame = { pixels: Uint8Array; palette: Uint8Array } | { rgba: Uint8Array; width?: number; height?: number };

/** One part of a voxel model (a limb: a body, a turret), placed in the model's space. */
export interface VoxelPart {
    /** Which file and limb it's from, e.g. "htnktur.vxl › DUMMY01". */
    name: string;
    size: [number, number, number];
    /** Palette index per voxel, x fastest, then y, then z; 0 is empty. */
    colors: Uint8Array;
    /** Which way each voxel faces, for lighting: x, y, z per voxel (all 0 where there's no normal). */
    normals?: Float32Array;
    /** Where the box's corners go: voxel (0, 0, 0) at min, voxel (size) at max. */
    min: [number, number, number];
    max: [number, number, number];
    /** For each animation frame, a 3 × 4 transform, row by row (none: it stays put). */
    frames: Float32Array[];
    /** Moves the part after its animation, in voxels: a turret's place on the hull (art.ini's TurretOffset). */
    offset?: [number, number, number];
}

export interface TableColumn {
    key: string;
    label: string;
    /** Sorts as numbers. */
    numeric?: boolean;
    /** Hidden by the program the file is for: it's shown, and marked so. */
    hidden?: boolean;
}

export interface TableRow {
    group: string;
    /** As a column's. */
    hidden?: boolean;
    cells: Record<string, string>;
    /** For a column, the files its cell can open: the first one found among the files in use. */
    files?: Record<string, string[]>;
    /** For a column, where in the file what its cell names is: picking the cell shows those bytes in the Structure view. */
    places?: Record<string, { offset: number; length: number }>;
}

export type Preview =
    | {
          kind: 'images';
          frames: IndexedImage[];
          /** 768 bytes of 8-bit RGB, when the file brings its own. */
          palette?: Uint8Array;
          /** The file `palette` came from, when it isn't this one: the palette the game draws it with (cameo.pal). */
          paletteName?: string;
          transparentIndex?: number;
          /** An index the game draws as darkening rather than as its palette color. */
          shadowIndex?: number;
          /** Lay the frames out this many to a row with no gaps, when together they make one picture (a tile set's template). */
          columns?: number;
          /** What some of the colors stand for, e.g. the terrain kinds on a map. */
          legend?: { label: string; index: number }[];
          /** The palette entries the game recolors for the owner's team, first and last. */
          remap?: [number, number];
          /**
           * A switch for something drawn over the pictures, on in `frames` (a multiplayer map's start positions): the
           * pictures without it are made when it's turned off. `startsOff` shows those first (a mission's triggers and
           * waypoints, there to turn on); `legend` is a key to what it draws, shown while it's on.
           */
          toggle?: { label: string; off(): IndexedImage[]; startsOff?: boolean; legend?: { label: string; index: number }[] };
      }
    | { kind: 'palette'; /** 256 colors as 8-bit RGB. */ colors: Uint8Array }
    /**
     * A dialog box as a program lays it out, to be drawn: its size and every control's place in dialog units, which
     * `units` turns into pixels (from the dialog's font), and what each control is and says.
     */
    | {
          kind: 'dialog';
          title: string;
          /** Whether it has a title bar. */
          caption: boolean;
          width: number;
          height: number;
          /** Pixels to a dialog unit, across and down. */
          units: [number, number];
          font: { name: string; size: number };
          controls: DialogControl[];
      }
    /** A true-color picture. */
    | {
          kind: 'picture';
          width: number;
          height: number;
          /** 8-bit RGBA, row by row. */
          rgba: Uint8Array;
          /** A switch for a way of drawing it, on in `rgba` (a map's lighting): the picture without it is drawn when it's turned off. */
          toggle?: { label: string; off(): Uint8Array };
      }
    | ({ kind: 'audio' } & AudioClip)
    /**
     * A Flash movie, the file itself, to play in Ruffle on request (it runs the movie's scripts, in a sandboxed frame):
     * the stage's size in pixels, to frame it.
     */
    | { kind: 'flash'; width: number; height: number }
    | {
          kind: 'video';
          width: number;
          height: number;
          frameCount: number;
          fps: number;
          /**
           * Decodes a frame on demand (movies are too big to decode up front). Fastest in order. `playing` asks for
           * what keeps up while the movie plays: a large movie may answer with a smaller picture. A decoder that works
           * in the background (the browser's own, WebCodecs) answers with a promise.
           */
          frame(index: number, playing?: boolean): VideoFrame | Promise<VideoFrame>;
          audio?: AudioClip;
          /** The movie's other sound tracks, to pick from instead of `audio`. */
          otherAudio?: { title: string; clip: AudioClip }[];
          /** What `audio` is called when there are others to pick from. */
          audioTitle?: string;
          /** The frames have an alpha plane: shown over a checkerboard. */
          transparent?: boolean;
      }
    | {
          kind: 'text';
          text: string;
          /** Show this many lines, the rest scrolling inside: for a long outline with more previews below it. */
          maxLines?: number;
          /** What it's written in, for coloring its syntax. */
          language?: 'xml' | 'html';
      }
    /** Rows of values in groups, to filter and sort; a cell can name files to open. A `sheet` is a spreadsheet's cells, its first column the rows' numbers. `note` is said above it. */
    | { kind: 'table'; columns: TableColumn[]; groups: string[]; rows: TableRow[]; sheet?: boolean; note?: string }
    /** A voxel model, to turn around in 3D. */
    | {
          kind: 'voxels';
          parts: VoxelPart[];
          frameCount: number;
          /** 8-bit RGB, when the file brings a usable one. */ palette?: Uint8Array;
          /** The owner's color range, first and last. */ remap?: [number, number];
      }
    /** Music as its notes on a timeline, played along with its sound. */
    | {
          kind: 'music';
          /** Each note: when it starts and ends (seconds), its channel (0 to 15) and pitch (a MIDI note number). */
          notes: MusicNote[];
          /** In seconds. */
          length: number;
          /** The music rendered, when it plays here; it may be shorter than the notes. */
          audio?: AudioClip;
          /** Said beneath it: how it's played, and what doesn't play. */
          note: string;
      }
    /** Formatted pages, laid out as the program that shows them does: a help file's topics, with links between them. */
    | DocumentPreview
    /**
     * A place on Earth (a photo's GPS position), in degrees, north and east positive: drawn on a world map that comes
     * with the app, so nothing about it leaves the page unless the person follows the link out. `facts` are said
     * beside it (its altitude, how accurate it is), and `note` beneath, for anything that makes it doubtful.
     */
    | { kind: 'map'; latitude: number; longitude: number; facts: [string, string][]; note?: string }
    | DrawingPreview
    | SlidesPreview
    /** Several previews of the same file, e.g. a mission's map and its text. */
    | { kind: 'stack'; items: { title: string; preview: Preview }[] };

/**
 * A picture made of shapes, text and smaller pictures (a Windows metafile), drawn in order on white paper. Everything is
 * placed in the drawing's own units, y down; `view` is the part of them that's shown.
 */
export interface DrawingPreview {
    kind: 'drawing';
    /** Left, top, width and height, in the drawing's units. */
    view: [number, number, number, number];
    /** Its natural size, in pixels at 96 to the inch. */
    width: number;
    height: number;
    items: DrawingItem[];
    /** The pictures items and fills name by their place here. */
    pictures: { width: number; height: number; /** 8-bit RGBA, row by row. */ rgba: Uint8Array }[];
    /** The shapes items are cut to, each named by its place here. */
    clips: DrawingClip[];
    /** Said beneath it: what isn't drawn, or only nearly. */
    note?: string;
}

export interface DrawingClip {
    /** As in SVG: M, L, C and Z, absolute. */
    path: string;
    rule: 'nonzero' | 'evenodd';
    /** Another it's inside: what shows is in both. */
    within?: number;
}

/** A matrix as SVG and canvas write it: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];

/** What a shape is filled with. Colors are CSS's. */
export type DrawingPaint =
    | { kind: 'color'; color: string }
    /** Lines 8 pixels apart: across, down, falling \\, rising /, a grid, a slanted grid. `back` is between them. */
    | { kind: 'hatch'; style: 0 | 1 | 2 | 3 | 4 | 5; color: string; back?: string }
    /** A picture repeated, its pixels placed by `matrix`. */
    | { kind: 'tile'; picture: number; matrix: Matrix }
    /** Colors changing along a line, or out from a point; its points are in the space `matrix` places. */
    | {
          kind: 'gradient';
          shape: 'linear' | 'radial';
          from: [number, number];
          /** The line's other end, or how far out it goes, across and down. */ to: [number, number];
          stops: [number, string][];
          matrix?: Matrix;
          /** Between two circles instead, around `from` and `to`, with these radii (a radial one only). */
          radii?: [number, number];
      }
    /** A drawing repeated, its view the step from one to the next, placed by `matrix`. `reach` is how much of it shows past its view, in steps. */
    | { kind: 'pattern'; drawing: DrawingPreview; matrix: Matrix; reach?: number };

/** How it's put over what's there: 'multiply' and the like are how metafiles' raster operations are done. */
export type DrawingBlend =
    'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'color-dodge' | 'color-burn' | 'hard-light' | 'soft-light' | 'difference' | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity';

/** Another drawing, in the units of the drawing the item is in, that says how much of one shows: by how solid it is there, or how light. */
export interface DrawingMask {
    drawing: DrawingPreview;
    by: 'alpha' | 'luminosity';
    /** What's behind it, for `luminosity`: CSS's color. */
    back: string;
    /** What each of the 256 levels becomes, when they're not taken as they are. */
    levels?: Uint8Array;
}

export type DrawingItem = { clip?: number; blend?: DrawingBlend; /** 1 is solid. */ opacity?: number } & (
    | {
          kind: 'shape';
          /** As in SVG: M, L, C and Z, absolute. */
          path: string;
          rule?: 'nonzero' | 'evenodd';
          fill?: DrawingPaint;
          /** A width of 0 is the thinnest line there is. */
          stroke?: {
              paint: DrawingPaint;
              width: number;
              /** In widths of the line, or in the drawing's units when `measured`. */ dash?: number[];
              dashFrom?: number;
              measured?: boolean;
              /** The pen's shape, when it isn't round: the space `width` and the dashes are measured in, stretched or slanted by this (a matrix's first four). */
              pen?: [number, number, number, number];
              cap: 'butt' | 'round' | 'square';
              join: 'miter' | 'round' | 'bevel';
              miter: number;
          };
      }
    | {
          kind: 'picture';
          picture: number;
          /** The part of it to draw: left, top, width, height, in its pixels. */
          source: [number, number, number, number];
          /** Where that part goes: a square of 1 by 1, its corner at 0, 0, placed by this. */
          matrix: Matrix;
          /** Smoothed when it's made larger too, as Office shows pictures; Windows shows a metafile's own pixels. */
          smooth?: boolean;
      }
    | DrawingWords
    /** Another drawing, its whole view placed as a picture is. */
    | {
          kind: 'drawing';
          drawing: DrawingPreview;
          matrix: Matrix;
          /** Drawn aside, then put over what's there as one thing: its own parts don't mix with it. */
          group?: boolean;
          mask?: DrawingMask;
      }
    | {
          kind: 'text';
          text: string;
          /** Places the text: its baseline (or `box`) starts at 0, 0, in units `size` is in. */
          matrix: Matrix;
          /** The font's size (its em), in those units. */
          size: number;
          face: string;
          family?: DocumentStyle['family'];
          weight: number;
          italic?: boolean;
          underline?: boolean;
          strike?: boolean;
          paint: DrawingPaint;
          /** A line round each letter, its width in the units `size` is in. */
          stroke?: { color: string; width: number };
          /** A color behind it. */
          back?: string;
          align?: 'left' | 'center' | 'right';
          baseline?: 'top' | 'baseline' | 'bottom';
          /** Where each character goes along the line, and last where the line ends; the font's own spacing without it. */
          places?: number[];
          /** It starts where the text before it ended, as measured when that was drawn. */
          follows?: boolean;
          /** Read from right to left. */
          rtl?: boolean;
          /** Lines are broken to fit this, and placed in it. */
          box?: { width: number; height: number; line: 'top' | 'middle' | 'bottom'; wrap: boolean };
      }
);

/** Paragraphs in a box, as a slide has them: their lines are broken when they're drawn, by the fonts there are. */
export interface DrawingWords {
    kind: 'words';
    /** Places the box, its corner at 0, 0; every size here is in the units it's in. */
    matrix: Matrix;
    width: number;
    height: number;
    /** Where the text stands in it when there's room to spare, or too little. */
    line: 'top' | 'middle' | 'bottom';
    wrap: boolean;
    /** Side by side, and the gap between them. */
    columns?: { count: number; gap: number };
    paragraphs: DrawingParagraph[];
}
export interface DrawingParagraph {
    /** An empty paragraph has one with no text, for its height. */
    runs: DrawingRun[];
    align?: 'left' | 'center' | 'right' | 'justify';
    rtl?: boolean;
    /** Kept free on the side it starts from, and on the other. */
    left?: number;
    right?: number;
    /** From there, for the first line: negative hangs it out. */
    first?: number;
    before?: number;
    after?: number;
    /** Between lines: as many times the font's own height, or exactly this. */
    lines?: { times: number } | { exact: number };
    /** Stands where the first line starts, before its text. */
    bullet?: DrawingRun;
    tabs?: { at: number; align: 'left' | 'center' | 'right' }[];
    /** Between the stops after those. */
    tabEvery?: number;
}
export interface DrawingRun {
    /** A line break is \n, a tab \t. */
    text: string;
    size: number;
    face?: string;
    family?: DocumentStyle['family'];
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    strike?: boolean;
    /** How far it stands above the line (below, when negative), in ems of the size it'd have there; it's smaller then. */
    raise?: number;
    /** More between its characters. */
    space?: number;
    /** CSS's. */
    color: string;
    back?: string;
}

/** A presentation's slides, or a document's pages: each drawn when it's asked for. */
export interface SlidesPreview {
    kind: 'slides';
    /** What they're called: slides, unless it says. */
    of?: 'page';
    /** The first one's, in pixels at 96 to the inch: a page can have a size of its own, which its drawing says. */
    width: number;
    height: number;
    slides: { title: string; hidden?: boolean; /** What the speaker sees. */ notes?: string }[];
    draw(index: number): DrawingPreview;
    note?: string;
}

export interface DocumentPreview {
    kind: 'document';
    /** What the window showing it is called. */
    title: string;
    pages: DocumentPage[];
    /** The page it opens at. */
    start: number;
    /** How text is drawn; a run names one by its place here. */
    styles: DocumentStyle[];
    pictures: DocumentPicture[];
    /** Said beneath it: how faithfully it's drawn. */
    note?: string;
}

export interface DocumentPage {
    title: string;
    /** What stays put at the top while the rest scrolls (a help topic's title band). */
    fixed: DocumentBlock[];
    body: DocumentBlock[];
    /** CSS colors; the page's own when it doesn't say. */
    background?: string;
    fixedBackground?: string;
}

export type DocumentBlock = DocumentParagraph | DocumentTable | DocumentGroup;

/** Blocks set in from the ones around them: a quote's, or those under a list's item. */
export interface DocumentGroup {
    kind: 'group';
    blocks: DocumentBlock[];
    /** In points. */
    indent: number;
    /** A CSS color for a line down its left side. */
    bar?: string;
    spaceAfter?: number;
}

/** Lengths are in points. */
export interface DocumentParagraph {
    kind: 'paragraph';
    runs: DocumentRun[];
    align?: 'left' | 'right' | 'center';
    spaceBefore?: number;
    spaceAfter?: number;
    /** Positive: at least this; negative: exactly this. */
    lineSpacing?: number;
    indentLeft?: number;
    indentRight?: number;
    /** From the left indent, for the first line: negative hangs it out. */
    indentFirst?: number;
    tabs?: { at: number; align: 'left' | 'right' | 'center' }[];
    /** A CSS color behind it. */
    background?: string;
    /** Spaces and line breaks in its text are kept: a program's code. */
    keepSpaces?: boolean;
    border?: { top: boolean; left: boolean; bottom: boolean; right: boolean; thick: boolean; double: boolean };
}

export interface DocumentTable {
    kind: 'table';
    /** Each column's width and the gap before it; in points, or in shares of the page's width when `relative`. */
    columns: { width: number; gap: number }[];
    relative: boolean;
    /** Each row's cells, each cell's paragraphs, and tables inside it. */
    rows: DocumentBlock[][][];
    /** For each of those cells, how many columns and rows it covers, when any covers more than one. Cells it covers aren't in `rows`. */
    spans?: [across: number, down: number][][];
    /** Lines around its cells. */
    lines?: boolean;
    /** The color behind each of those cells, as CSS has it; none for the page's. */
    fills?: (string | undefined)[][];
}

export type DocumentRun =
    | { kind: 'text'; text: string; style: number; link?: DocumentLink }
    | { kind: 'break' }
    | { kind: 'tab' }
    | { kind: 'picture'; picture: number; place: 'inline' | 'left' | 'right'; link?: DocumentLink }
    /** Something it holds that isn't drawn here (a button, a window from a DLL, a video), said in words. */
    | { kind: 'object'; text: string; link?: DocumentLink };

export interface DocumentLink {
    /** The page it opens, when it's one of these. */
    page?: number;
    /** Opens over the page, rather than in its place. */
    popup?: boolean;
    /** What it does, in words: where it leads, or the macro it runs. */
    about: string;
}

export interface DocumentStyle {
    /** The font's name, as the file gives it. */
    face?: string;
    family?: 'serif' | 'sans-serif' | 'monospace' | 'cursive' | 'fantasy';
    /** In points. */
    size?: number;
    bold?: boolean;
    italic?: boolean;
    underline?: 'single' | 'double' | 'dotted';
    strike?: boolean;
    /** Smaller, above the line or below it: a footnote's number, H₂O's 2. */
    raise?: 'up' | 'down';
    /** A CSS color behind the text: a highlighter's. */
    back?: string;
    /** A CSS color. */
    color?: string;
}

export interface DocumentPicture {
    width: number;
    height: number;
    /** 8-bit RGBA, row by row; none for a drawing, or one that can't be drawn here. */
    rgba?: Uint8Array;
    /** A metafile, drawn at the picture's width and height. */
    drawing?: DrawingPreview;
    /** The size the document shows it at, in screen pixels, when that's not its own. */
    shown?: { width: number; height: number };
    about: string;
    /** Places on it that lead somewhere, in its pixels. */
    hotspots: { x: number; y: number; width: number; height: number; link: DocumentLink }[];
}

export interface MusicNote {
    start: number;
    end: number;
    channel: number;
    note: number;
}

/** Bytes to show in place of the file's own, e.g. a header after decryption. */
export interface Overlay {
    offset: number;
    bytes: Uint8Array;
    label: string;
}

/** Another file this one drew on (or looked for): a map's tile set, a model's animation. */
export interface Link {
    name: string;
    /** What it's for, e.g. "Tile set" or "Palette". */
    role: string;
    /** Where it was found (an archive path); absent when it wasn't. */
    source?: string;
}

export interface Parsed {
    /** A short description of what was found, e.g. "Red Alert MIX, encrypted header". */
    title: string;
    /** Headline facts, label then value. */
    summary: [string, string][];
    fields: Field[];
    entries?: Entry[];
    preview?: Preview;
    overlays?: Overlay[];
    /** Other files that would let this one show more, and what they'd add, e.g. "Open TEMPERAT.MIX as well to draw the real tiles." */
    wanted?: string;
    /** The other files it used, and those it looked for but didn't find. */
    links?: Link[];
    /**
     * Where the format's own data stops, when the parser marks bytes past it
     * in its fields (data after a GIF's trailer). Those bytes then get the
     * same checks as any found after the last field.
     */
    end?: number;
    /**
     * Other extensions this file rightly goes by, for what it holds: a library holding a type library may be named
     * .tlb. Only used to tell a misnamed file from one named for what it is.
     */
    alsoNamed?: string[];
    warnings: string[];
    /**
     * What a person should know before trusting the file: what it would run or reach for when opened (a document's
     * JavaScript, a program it starts), or what it hides. Shown with the other alerts, and the file is called suspicious.
     */
    alerts?: string[];
    /** It's encrypted, and its password would open it: what to tell the person asked for it, and whether the one they gave is wrong. */
    locked?: { why: string; wrong?: boolean };
}

export interface ParseContext {
    /** The file's name, when known. */
    name: string | null;
    /** The name it's shown under when its real one isn't known (an entry's label, e.g. "String table #7"), which may say more about it. */
    label?: string;
    /** Extra file names the user supplied, for archives that store hashes instead of names. */
    names: readonly string[];
    /** The password the user gave for it, when it's encrypted. */
    password?: string;
    /**
     * Files the user has opened (and those inside them) under this name, the
     * nearest to this file first. For formats that need a companion file: a
     * map's tiles, or the mission INI next to a map.
     */
    find?(name: string): Companion[];
    /** The file it was opened from, its password when the user gave one, and which entry of it this is (its label): for a part that can only be read with the rest. */
    inside?: { name: string; data: Uint8Array; entry: string; password?: string };
}

export interface Companion {
    data: Uint8Array;
    /** The archive it's in, as a path (e.g. "MAIN.MIX › temperat.mix"), or its own name if opened alone. */
    source: string;
}

/** The part of a format that loads on demand. */
export interface FormatParser {
    parse(data: Uint8Array, context: ParseContext): Parsed;
}

/** What the registry knows about a format before loading it. */
export interface FormatDescriptor {
    id: string;
    name: string;
    extensions: string[];
    /** A cheap check of the first bytes. Must not throw. */
    sniff(data: Uint8Array): boolean;
    /** False when the extension is shared by other files too (.dat, .bin), so it only counts alongside a sniff. */
    byNameAlone?: boolean;
    /**
     * Whole file names that say what it is, as a game looks for them (Dune 2000's VARS.BIN): a file by one of these
     * names is taken for it as one with its extension would be, though the extension alone doesn't suggest it.
     */
    fileNames?: string[];
    /** Other extensions its files go by, which don't by themselves suggest it (TD's sprites named for a theater: .tem, .sno). Only used to tell a misnamed file from one named the way the games name them. */
    alsoNamed?: string[];
    /** The parser uses `find`, so its result can change when the user opens more files. */
    companions?: boolean;
    /** It holds one file, packed whole, under that file's name (RefPack, CPS): the name is right when it's right for what's inside. */
    wraps?: boolean;
    /** Its preview is a picture with colors of its own, worth a thumbnail in a list of files. */
    thumbnail?: boolean;
    /** Its preview plays sound, worth a play button in a list of files. */
    sound?: boolean;
    /** Its files are parts of another, read with the rest of it: opening one brings the file it's in along (see ParseContext.inside). */
    partOf?: boolean;
    load(): Promise<FormatParser>;
}
