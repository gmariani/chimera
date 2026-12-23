import { Bytes, bytesLabel, field } from '../../core/bytes';
import { type Budget, h, textOf } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { flagsField, type Flag } from '../pe-fields';
import { languageName } from '../win-resources';
import { HelpReader, type References } from './values';

/**
 * Windows Help's |SYSTEM file: 0x036C, the version of the compiler's format (15 for Windows 3.0's HC30, 21 for
 * Windows 3.1's HC31, 27 for MediaView, 33 for Windows 95's HCW), 1, when it was made, and flags (4 or 8: its topics
 * LZ77-packed, in 4 or 2 KB blocks). Then Windows 3.0's has its title; later ones have records, each a type and a size:
 * the title, the copyright, the topic it opens at, macros run when it opens, its icon, its windows, the language. As
 * helpdeco's helpfile.txt describes it.
 */

export interface HelpWindow {
    type: string;
    name: string;
    caption: string;
    /** Left, top, width, height, in thousandths of the screen. */
    place?: [number, number, number, number];
    /** CSS colors of its scrolling part and of its non-scrolling band, when it gives them. */
    background?: string;
    fixedBackground?: string;
}

export interface HelpSystem {
    minor: number;
    flags: number;
    made?: string;
    title: string;
    copyright: string;
    citation: string;
    /** The topic it opens at (a TOPICOFFSET). */
    contents?: number;
    macros: string[];
    windows: HelpWindow[];
    icon?: Uint8Array;
    language?: string;
    font?: string;
    contentsFile?: string;
    fields: Field[];
    problems: string[];
}

/** Each kind of record: its name, helpfile.txt's name for it, and what it's for. */
const RECORDS: Record<number, [string, string, string]> = {
    1: ['Title', 'TITLE', 'What WinHelp’s title bar says.'],
    2: ['Copyright', 'COPYRIGHT', 'Shown in WinHelp’s About box.'],
    3: ['Contents topic', 'CONTENTS', 'The topic the file opens at, and the Contents button goes to.'],
    4: ['Macro run on opening', 'CONFIG', 'WinHelp runs it when the file is opened. Macros add buttons and menus, and can also start programs and call DLLs.'],
    5: ['Icon', 'ICON', 'Shown when WinHelp is minimized: a whole .ico file.'],
    6: ['Window', 'WINDOW', 'A window topics can be shown in: its name, place, title and colors.'],
    8: ['Citation', 'CITATION', 'Added to the end of text copied from a topic.'],
    9: ['Language', 'LCID', 'The language its keywords are sorted by.'],
    10: ['Contents file (.cnt)', 'CNT', 'The file with its table of contents, for Windows 95’s Contents page.'],
    11: ['Character set', 'CHARSET', 'The character set its text is in, by Windows’ number for it.'],
    12: ['Default font', 'DEFFONT', 'The font for WinHelp’s own dialogs.'],
    13: ['Group', 'GROUPS', 'A named group of topics, which a multimedia title can be searched by.'],
    14: ['Index separators', 'INDEX_S.', 'The characters that part a keyword from the one under it in the index.'],
    18: ['Language name', 'LANGUAGE', 'The language of a multimedia title.'],
    19: ['DLLs', 'DLLMAPS', 'A DLL the title uses: what the title calls it, then its file for 16- and 32-bit Windows, each as released and for debugging.'],
};

const WINDOW_FLAGS: Flag[] = [
    [0x0001, 'Type given', 'TypeIsValid', 'It says what type of window it is.'],
    [0x0002, 'Name given', 'NameIsValid', 'It has a name.'],
    [0x0004, 'Caption given', 'CaptionIsValid', 'It says what its title bar says.'],
    [0x0008, 'Left given', 'XIsValid', 'It says where its left edge is.'],
    [0x0010, 'Top given', 'YIsValid', 'It says where its top edge is.'],
    [0x0020, 'Width given', 'WithIsValid', 'It says how wide it is.'],
    [0x0040, 'Height given', 'HeigthIsValid', 'It says how high it is.'],
    [0x0080, 'Maximize given', 'MaximizeWindow', 'It says whether it opens filling the screen.'],
    [0x0100, 'Color given', 'RGBIsValid', 'It has a background color.'],
    [0x0200, 'Band color given', 'RGBNSRIsValid', 'It has a background color for the band at the top that doesn’t scroll.'],
    [0x0400, 'Always on top', 'WindowsAlwaysOnTop', 'It stays in front of other programs’ windows.'],
    [0x0800, 'Fits its height', 'AutoSizeHeight', 'It’s made as high as the topic it shows.'],
];

const CHARSETS: Record<number, string> = {
    0: 'Western',
    1: 'the system’s own',
    2: 'symbols',
    77: 'Macintosh',
    128: 'Japanese',
    129: 'Korean',
    134: 'Simplified Chinese',
    136: 'Traditional Chinese',
    161: 'Greek',
    162: 'Turkish',
    177: 'Hebrew',
    178: 'Arabic',
    186: 'Baltic',
    204: 'Russian',
    222: 'Thai',
    238: 'Eastern European',
    255: 'the OEM one',
};
const charset = (v: number) => CHARSETS[v] ?? `number ${v}`;

/** Windows' window record (SECWINDOW), and MediaView 2's, longer (MVBWINDOW, as helpdeco's source has it). */
const WINDOW = 90;
const MEDIAVIEW_WINDOW = 132;

/** The compiler a format version is from. */
export function compilerOf(minor: number): string {
    return minor <= 16 ? 'Windows 3.0, HC30' : minor <= 21 ? 'Windows 3.1, HC31' : minor === 27 ? 'MediaView' : minor === 33 ? 'Windows 95, HCW 4.0' : `format ${minor}`;
}

export function readSystem(data: Uint8Array, at: number, end: number, budget: Budget, refs: References): HelpSystem {
    const b = new Bytes(data);
    const text = (from: number, to: number) => textOf(data.subarray(from, Math.min(to, end))).replace(/\0.*$/s, '');
    const minor = b.u16(at + 2);
    const date = b.u32(at + 6);
    const flags = b.u16(at + 10);
    const s: HelpSystem = { minor, flags, title: '', copyright: '', citation: '', macros: [], windows: [], fields: [], problems: [] };
    if (b.u16(at) !== 0x036c) s.problems.push(`Its |SYSTEM file doesn’t start with 0x036C, as one does.`);
    // Seconds since 1970, as C's time_t (helpfile.txt's 1980 is a slip: the dates come out 10 years late with it).
    if (date) s.made = new Date(date * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
    const r = new HelpReader(data, at);
    r.u16('Signature', 'Magic', { hex: true, note: 'Every |SYSTEM file starts with 0x036C.' });
    r.u16('Format', 'Minor', { show: (v) => `${v}: ${compilerOf(v)}`, note: 'The version of the help file format, which each help compiler had its own of.' });
    r.u16('Major version', 'Major', { note: 'Always 1.' });
    r.u32('Made', 'GenDate', { show: () => s.made ?? 'not said', note: 'When it was compiled, in seconds since the start of 1970.' });
    r.u16('Flags', 'Flags', {
        show: (v) => (minor <= 16 ? `${v}, not used` : v === 4 ? '4: packed, in 4 KB blocks' : v === 8 ? '8: packed, in 2 KB blocks' : v ? `${v}: not known` : '0: not packed'),
        note:
            minor <= 16
                ? 'How the topics are packed. Windows 3.0’s never are, and real files have all sorts of numbers here.'
                : 'How the topics are packed: 4 for LZ77 in blocks of 4 KB, 8 for LZ77 in blocks of 2 KB, 0 for not at all.',
    });
    if (minor <= 16) {
        s.title = text(r.at, end);
        if (r.at < end) {
            r.string('Title', 'HelpFileTitle', end, 'What WinHelp’s title bar says.');
            r.bytes('Unused', undefined, end - r.at, 'After the title: whatever was in the compiler’s memory.');
        }
    }
    while (minor > 16 && r.at + 4 <= end) {
        const p = r.at;
        const type = b.u16(p);
        const size = b.u16(p + 2);
        const v = p + 4;
        if (v + size > end) {
            s.problems.push(`A record of its |SYSTEM file (type ${type}) runs past the file’s end.`);
            r.push(field('Cut short', p, end - p, bytesLabel(end - p)));
            r.at = end;
            break;
        }
        const multimedia = minor === 27;
        const [name, term, about] =
            type === 12 && multimedia
                ? ['Word breaker', 'FTINDEX', 'The DLL and function that split one kind of text into words, for full-text search.']
                : type === 14 && (multimedia || size === 110)
                  ? ['Keyword index', 'KEYINDEX', 'An index of the title’s own: its three internal files, and what it’s called.']
                  : (RECORDS[type] ?? [`Record of kind ${type}`, undefined, 'What this kind of record holds isn’t known.']);
        r.group(
            name,
            term,
            () => {
                r.u16('Kind', 'RecordType', { show: (k) => `${k}: ${RECORDS[k] ? name : 'not known'}`, note: 'What the record says.' });
                r.u16('Size', 'DataSize', { show: bytesLabel, note: 'How big what follows is.' });
                let value = '';
                const string = (label: string, what: string) => {
                    const t = text(v, v + size);
                    if (size) r.string(label, what, v + size);
                    return t;
                };
                if (type === 1) value = s.title = string('Text', 'Title');
                else if (type === 2) value = s.copyright = string('Text', 'Copyright');
                else if (type === 3 && size >= 4) {
                    s.contents = b.u32(v);
                    value = h(s.contents, 8);
                    r.u32('Opens at', 'Contents', { hex: true, note: 'A TOPICOFFSET: the topic’s block × 32,768, and how many characters come before it in the block.' });
                    if (!r.quiet) refs.add(r.fields.at(-1)!, 'offset', s.contents);
                } else if (type === 4) s.macros.push((value = string('Macro', 'Macro')));
                else if (type === 5) {
                    s.icon = data.subarray(v, v + size);
                    value = bytesLabel(size);
                    r.bytes('Icon file', 'Icon', size, 'Listed under Contents, to open on its own.');
                } else if (type === 6 && size >= WINDOW) value = windowRecord(s, r, size === MEDIAVIEW_WINDOW);
                else if (type === 8) value = s.citation = string('Text', 'Citation');
                else if (type === 9 && size >= 10) {
                    // helpfile.txt has the language first, of 4 numbers; real files have 5, the language last, as helpdeco's source reads them.
                    for (let i = 0; i < 4; i++) r.u16(`Sorting option ${i + 1}`, `LCID[${i}]`, { hex: true, note: 'How the keywords are sorted: what each number says isn’t known.' });
                    value = s.language = languageName(b.u16(v + 8));
                    r.u16('Language', 'LCID[4]', { show: languageName, note: 'Windows’ number for the language (an LCID).' });
                } else if (type === 10) value = s.contentsFile = string('File name', 'ContentFileName');
                else if (type === 11 && size >= 2) {
                    value = charset(b.u16(v));
                    r.u16('Character set', 'Charset', { show: charset });
                } else if (type === 12 && !multimedia && size >= 3) {
                    value = s.font = `${text(v + 2, v + size)}, ${data[v]} points`;
                    r.u8('Size', 'HeightInPoints', { show: (k) => `${k} points` });
                    r.u8('Character set', 'Charset', { show: charset });
                    r.string('Font', 'FontName', v + size);
                } else if (term === 'KEYINDEX' && size >= 110) {
                    value = text(v + 30, v + 110);
                    r.fixed('B+ tree', 'btreename', 10, 'The internal file with the keywords. Its second character says which footnote defined them.');
                    r.fixed('Map', 'mapname', 10, 'The internal file for scrolling them.');
                    r.fixed('Topics', 'dataname', 10, 'The internal file with the topics they lead to.');
                    r.fixed('Title', 'title', 80, 'What the index is called.');
                } else if (type === 19) {
                    const names: string[] = [];
                    for (const [label, what] of [
                        ['Called', 'Name'],
                        ['16-bit', 'Win16RetailDLL'],
                        ['16-bit, for debugging', 'Win16DebugDLL'],
                        ['32-bit', 'Win32RetailDLL'],
                        ['32-bit, for debugging', 'Win32DebugDLL'],
                    ])
                        if (r.at < v + size) names.push(r.string(label, what, v + size));
                    value = names.join(', ');
                } else if (type === 13 || type === 14 || type === 12 || type === 18) value = string('Text', { 12: 'dtype', 13: 'Group', 14: 'IndexSeparators', 18: 'language' }[type]!);
                else value = size ? JSON.stringify(text(v, v + size)).slice(0, 80) : '';
                r.bytes(r.at === v ? 'Data' : 'Unused', undefined, v + size - r.at);
                return value;
            },
            about
        );
        r.at = v + size;
    }
    if (r.at < end) r.bytes('Too short for a record', undefined, end - r.at);
    s.fields = r.fields;
    budget.take(...s.fields);
    return s;
}

/** A window (record 6), read at `r`: its fields, and what it is added to `s.windows`. */
function windowRecord(s: HelpSystem, r: HelpReader, mediaView: boolean): string {
    const valid = r.u16At(r.at);
    r.push(flagsField('Says', r.at, 2, valid, WINDOW_FLAGS, 'Which of the values after it count: the rest are the reader’s own to choose.', 'Flags'));
    r.at += 2;
    const w: HelpWindow = {
        type: r.fixed('Type', 'Type', 10, '“main” for WinHelp’s own window, “secondary” for another.'),
        name: r.fixed('Name', 'Name', 9, 'What jumps and macros call it.'),
        caption: r.fixed('Caption', 'Caption', 51, 'What its title bar says.'),
    };
    if (mediaView) r.u8('More flags', 'MoreFlags', { hex: true, note: 'What they say isn’t known.' });
    const of1000 = (note: string) => ({ show: (v: number) => `${v} of 1,000`, note: `${note}, in thousandths of the screen.` });
    const place: HelpWindow['place'] = [
        r.i16('Left', 'X', of1000('Where its left edge is')),
        r.i16('Top', 'Y', of1000('Where its top edge is')),
        r.i16('Width', 'Width', of1000('How wide it is')),
        r.i16('Height', 'Height', of1000('How high it is')),
    ];
    if (valid & 0x78) w.place = place;
    r.u16('Maximize', 'Maximize', { hex: true, note: 'Whether it opens filling the screen, and window styles.' });
    if (mediaView) {
        r.color('Top color', 'TopRgb');
        r.bytes('Not known', 'Unknown', 25);
    }
    const background = r.color('Background', 'Rgb', 'Behind the part that scrolls: red, green, blue and an unused byte.');
    const fixedBackground = r.color('Band’s background', 'RgbNsr', 'Behind the band at the top that doesn’t scroll.');
    if (valid & 0x100) w.background = background;
    if (valid & 0x200) w.fixedBackground = fixedBackground;
    if (mediaView)
        for (const [name, term] of [
            ['Left, second', 'X2'],
            ['Top, second', 'Y2'],
            ['Width, second', 'Width2'],
            ['Height, second', 'Height2'],
            ['Left, third', 'X3'],
            ['Top, third', 'Y3'],
        ])
            r.i16(name, term, { note: 'What this second and third place are for isn’t known.' });
    s.windows.push(w);
    return [w.name || 'main', w.caption && JSON.stringify(w.caption)].filter(Boolean).join(', ');
}
