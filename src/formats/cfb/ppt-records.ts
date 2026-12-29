import { bytesLabel, fileTime } from '../../core/bytes';
import { type BitPart, FieldReader, glimpse, h, n, notBrokenDown, numberText, plural, quoted } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { zlibFields } from '../../core/zlib-fields';
import { encryptionHeader } from './crypto-header';
import { type ArtClient, readOfficeArt } from './office-art';
import { ANIMATIONS } from './ppt-animation';
import { DEEPEST, type Deck, narrowText, recordAt, u32 } from './ppt-deck';
import {
    ACTIONS,
    AFTER_EFFECTS,
    ALBUM_FRAMES,
    ALBUM_LAYOUTS,
    ASPECTS,
    BUILDS,
    BUILTIN_SOUNDS,
    DIFFERENCES,
    EFFECTS,
    JUMPS,
    LAYOUTS,
    LINE_BREAKS,
    LINK_KINDS,
    OLE_KINDS,
    OLE_SUBTYPES,
    PANES,
    PLACEHOLDERS,
    PLACEHOLDER_SIZES,
    PRINTED,
    PRINT_COLORS,
    SCHEME_COLORS,
    SLIDE_SIZES,
    SPEEDS,
    TEXT_BUILDS,
    TEXT_TYPES,
    TRANSITIONS,
    VERBS,
    VIEWS,
    WEB_BROWSERS,
    WEB_COLORS,
} from './ppt-names';
import { characterFormat, characterFormat10, characterFormat9, colorIndex, inches, paragraphFormat, paragraphFormat9, textProperties, textRuler } from './ppt-text';

/**
 * The records of a PowerPoint presentation, each explained ([MS-PPT] 2.3 to 2.12). A record is 8 bytes that say what it is
 * and how long, then other records (when the low 4 bits are 15) or values of its own. What some mean depends on the
 * record they're in: a string's instance says which of its container's strings it is.
 */

export interface Scope {
    instance: number;
    /** Whether it holds other records. */
    container: boolean;
    /** Where the record ends. */
    end: number;
    /** Names the record by what it turned out to be. */
    rename(name: string, term?: string): void;
}
/** A kind of record: its term, plain name, what it's for, and what reads the values in it. */
export type RecordKind = [term: string, name: string, note: string, read?: (r: FieldReader, deck: Deck, c: Scope) => string | void];

const UNUSED = 'Ignored.';
const ZERO = 'Always 0.';
const PLACE_NOTE = 'By its number in the directory of objects, which says where in the stream it is.';
const POINTS = 'In 576ths of an inch.';

const flag = (shift: number, name: string, term: string, note: string): BitPart => [shift, 1, name, term, note];
const milliseconds = (v: number) => (v % 1000 ? `${n(v)} ms` : plural(v / 1000, 'second'));
const point = (r: FieldReader, name: string, term: string, note: string, words: [string, string] = ['Across', 'Down']) => {
    let says = '';
    r.group(
        name,
        term,
        () => {
            const x = r.i32(words[0], `${term}.x`, { note: POINTS, show: inches });
            const y = r.i32(words[1], `${term}.y`, { note: POINTS, show: inches });
            return (says = `${inches(x).replace(' in', '')} × ${inches(y)}`);
        },
        note
    );
    return says;
};
const ratio = (r: FieldReader, name: string, term: string, note: string) => {
    let says = '';
    r.group(
        name,
        term,
        () => {
            const a = r.i32('Out of', `${term}.numer`, { note: 'The number on top of the fraction.' });
            const b = r.i32('Whole', `${term}.denom`, { note: 'The number under it.' });
            return (says = b ? `${numberText(Number(((a / b) * 100).toPrecision(4)))}%` : 'No size');
        },
        note
    );
    return says;
};
/** A Windows SYSTEMTIME. */
const dateTime = (r: FieldReader, name: string, term: string, note: string) => {
    let says = '';
    r.group(
        name,
        term,
        () => {
            const two = (v: number) => String(v).padStart(2, '0');
            const [year, month, , day, hour, minute, second] = (
                [
                    ['Year', 'wYear'],
                    ['Month', 'wMonth'],
                    ['Day of the week', 'wDayOfWeek'],
                    ['Day', 'wDay'],
                    ['Hour', 'wHour'],
                    ['Minute', 'wMinute'],
                    ['Second', 'wSecond'],
                    ['Milliseconds', 'wMilliseconds'],
                ] as const
            ).map(([part, partTerm]) => r.u16(part, partTerm, { note: part === 'Day of the week' ? 'Counting from Sunday, which is 0.' : 'Part of the date and time.', show: String }));
            return (says = year ? `${year}-${two(month)}-${two(day)} ${two(hour)}:${two(minute)}:${two(second)}` : 'None');
        },
        note
    );
    return says;
};
const wideColor = (r: FieldReader, name: string, term: string, note: string) => {
    const css = `#${[0, 2, 4].map((i) => (r.u16At(r.at + i) >> 8).toString(16).padStart(2, '0')).join('')}`;
    r.group(
        name,
        term,
        () => {
            for (const c of ['red', 'green', 'blue']) r.u16(c[0].toUpperCase() + c.slice(1), c, { note: 'From 0 to 65,535.' });
            return css;
        },
        note
    );
    return css;
};
/** Bytes that are a package of XML files, as the .pptx format keeps them. */
const packaged =
    (term: string, what: string): NonNullable<RecordKind[3]> =>
    (r, _d, c) => {
        const zip = r.u16At(r.at) === 0x4b50;
        r.bytes(zip ? 'Package' : 'Data', term, c.end - r.at, zip ? `${what}, in a ZIP archive of XML, as a .pptx has it. It’s in this file’s entries.` : `${what}.`);
    };
const xml =
    (term: string, note: string): NonNullable<RecordKind[3]> =>
    (r, _d, c) => {
        const text = new TextDecoder().decode(r.data.subarray(r.at, c.end));
        const f = r.push({ name: 'XML', offset: r.at, length: c.end - r.at, value: glimpse(text, 200), note, term });
        if (text.trimStart().startsWith('<')) Object.assign(f, { value: text.slice(0, 20_000), language: 'xml' });
        r.at = c.end;
    };

const one =
    (name: string, term: string, note: string, show?: (v: number, deck: Deck) => string): NonNullable<RecordKind[3]> =>
    (r, deck) => {
        const say = (v: number) => (show ? show(v, deck) : n(v));
        return say(r.u32(name, term, { note, show: say }));
    };
const mark = (name: string): NonNullable<RecordKind[3]> => one('Character', 'position', `Which character of the text stands for the ${name}, counting from 0.`);
const wide = (r: FieldReader, name: string, term: string, bytes: number, note: string) => glimpse(r.utf16(name, term, bytes >> 1, note).replace(/\0.*$/s, ''));

/** A run of text formatting: how many characters, then what they have. */
function run(r: FieldReader, deck: Deck, i: number, end: number, term: string, paragraph: boolean): number {
    let count = 0;
    const f = r.group(
        `${paragraph ? 'Paragraphs’' : 'Characters’'} run ${n(i)}`,
        term,
        () => {
            count = r.u32('Characters', 'count', { note: 'How many characters it’s for, from where the last run ended.' });
            if (paragraph) r.u16('Level', 'indentLevel', { note: 'Which level of the outline the paragraphs are, counting from 0.' });
            const says = paragraph ? paragraphFormat(r, deck, end) : characterFormat(r, deck);
            return `${plural(count, 'character')}${says ? `: ${says[0].toLowerCase()}${says.slice(1)}` : ''}`;
        },
        paragraph ? 'How some paragraphs look.' : 'How some characters look.'
    );
    if (f) deck.budget.take(f);
    return count;
}

/** Items that fill the rest of a record. */
function fill(r: FieldReader, deck: Deck, end: number, least: number, read: (i: number) => Field | null): number {
    let i = 0;
    while (r.at + least <= end) {
        if (!deck.budget.open) {
            r.push(notBrokenDown(r.at, end - r.at, bytesLabel(end - r.at)));
            r.at = end;
            break;
        }
        const at = r.at;
        const f = read(++i);
        if (f) deck.budget.take(f);
        if (r.at <= at) break;
    }
    return i;
}

/** The formatting of each level of one kind of text, as a master or the document gives it. */
const masterStyle =
    (level: (r: FieldReader, deck: Deck, end: number) => string): NonNullable<RecordKind[3]> =>
    (r, deck, c) => {
        const levels = r.u16('Levels', 'cLevels', { note: 'How many levels of text it’s for: 5 at most.' });
        for (let i = 0; i < Math.min(levels, 5) && r.at + 4 <= c.end; i++)
            r.group(
                `Level ${n(i + 1)}`,
                `lstLvl${i + 1}`,
                () => {
                    if (c.instance >= 5 && level === styleLevel) r.u16('Level', 'level', { note: 'Which level it’s for, counting from 0.' });
                    return level(r, deck, c.end);
                },
                'How text at this level looks.'
            );
        return `${TEXT_TYPES[c.instance] ?? `Text kind ${n(c.instance)}`}, ${plural(levels, 'level')}`;
    };
const styleLevel = (r: FieldReader, deck: Deck, end: number) => {
    r.group('Paragraphs', 'pf', () => paragraphFormat(r, deck, end), 'How its paragraphs look.');
    let says = '';
    r.group('Characters', 'cf', () => (says = characterFormat(r, deck)), 'How its letters look.');
    return says;
};
const styleLevel9 = (r: FieldReader) => {
    r.group('Paragraphs', 'pf9', () => paragraphFormat9(r), 'What PowerPoint 2000 added for its paragraphs.');
    r.group('Characters', 'cf9', () => characterFormat9(r), 'What PowerPoint 2000 added for its letters.');
    return 'What PowerPoint 2000 added';
};
const styleLevel10 = (r: FieldReader) => {
    r.group('Characters', 'cf10', () => characterFormat10(r), 'What PowerPoint 2002 added for its letters.');
    return 'What PowerPoint 2002 added';
};

const outlineHeader: RecordKind = [
    'OutlineTextPropsHeaderExAtom',
    'Which text',
    'Which text of the outline the properties after are for: its slide, its kind, and its place among those.',
    (r, deck) => {
        const id = r.u32('Slide', 'slideIdRef', { note: 'The slide’s ID.', show: deck.slide });
        const kind = r.pick('Kind of text', 'txType', 4, TEXT_TYPES, 'What the text is for.');
        return `${deck.slide(id)}, ${(TEXT_TYPES[kind] ?? 'unknown').toLowerCase()}`;
    },
];

/** The part a view shows, and how large. */
const viewInfo: NonNullable<RecordKind[3]> = (r) => {
    let says = '';
    r.group(
        'Scale',
        'curScale',
        () => {
            says = ratio(r, 'Across', 'x', 'How large things are, across.');
            ratio(r, 'Down', 'y', 'How large things are, down.');
            return says;
        },
        'How large things are in the view.'
    );
    r.bytes('Unused', 'unused1', 24, UNUSED);
    point(r, 'Top left', 'origin', 'Which place is at the view’s top left corner.');
    r.yes('Fits the window', 'fUseVarScale', 1, 'Whether the scale follows the window’s size. Not used in views without a scale of their own.');
    r.yes('Draft', 'fDraftMode', 1, 'Whether text is shown plain.');
    r.u16('Unused', 'unused2', { note: UNUSED });
    return says;
};

const DIFF_PARTS: Record<number, BitPart[]> = {
    0: [
        flag(2, 'Slide size', 'slideSize', 'The change to it isn’t shown.'),
        flag(3, 'Title slide’s placeholders', 'omitTitlePlace', 'The change to them isn’t shown.'),
        flag(4, 'Custom shows', 'namedShowList', 'The changes to them aren’t shown.'),
        flag(5, 'Slides’ footers', 'slideHeaderFooter', 'The changes to them aren’t shown.'),
        flag(6, 'Notes’ headers and footers', 'notesHeaderFooter', 'The changes to them aren’t shown.'),
    ],
    2: [
        flag(0, 'Color scheme', 'scheme', 'The change to it isn’t shown.'),
        flag(1, 'Background', 'background', 'The change to it isn’t shown.'),
        flag(4, 'Slide added', 'addSlide', 'It isn’t shown.'),
        flag(5, 'Slide deleted', 'deleteSlide', 'It isn’t shown.'),
        flag(6, 'Layout', 'layout', 'The change to it isn’t shown.'),
        flag(7, 'Transition', 'slideShow', 'The changes to it aren’t shown.'),
        flag(8, 'Header and footer', 'headerFooter', 'The changes to them aren’t shown.'),
        flag(10, 'Master', 'master', 'The change of master isn’t shown.'),
        flag(11, 'Place', 'position', 'The slide’s move isn’t shown.'),
        flag(12, 'Animations', 'timeNode', 'The changes to them aren’t shown.'),
    ],
    3: [
        flag(0, 'Color scheme', 'scheme', 'The change to it isn’t shown.'),
        flag(1, 'Background', 'background', 'The change to it isn’t shown.'),
        flag(12, 'Animations', 'timeNode', 'The changes to them aren’t shown.'),
        flag(13, 'Master added', 'addMainMaster', 'It isn’t shown.'),
        flag(14, 'Master deleted', 'deleteMainMaster', 'It isn’t shown.'),
        flag(15, 'Kept', 'locked', 'The change to whether it’s kept isn’t shown.'),
    ],
    7: [
        flag(0, 'Shape added', 'addShape', 'It isn’t shown.'),
        flag(1, 'Shape deleted', 'deleteShape', 'It isn’t shown.'),
        flag(2, 'Shapes in it', 'child', 'The changes to them aren’t shown.'),
        flag(3, 'Order', 'position', 'The change of what’s in front isn’t shown.'),
        flag(4, 'Recoloring', 'recolorInfo', 'The changes to it aren’t shown.'),
        flag(5, 'External object', 'externalObject', 'The changes to it aren’t shown.'),
        flag(6, 'Action under the mouse', 'interactiveInfoOnOver', 'The changes to it aren’t shown.'),
        flag(7, 'Action at a click', 'interactiveInfoOnClick', 'The changes to it aren’t shown.'),
        flag(9, '3D look', 'msopsid3DSettings', 'The changes to it aren’t shown.'),
        flag(10, 'In black and white', 'msopsidBWSettings', 'The changes to it aren’t shown.'),
        flag(11, 'Kind of shape', 'msopsidAutoShape', 'The change to it isn’t shown.'),
        flag(12, 'Line', 'msopsidLineStyle', 'The changes to it aren’t shown.'),
        flag(13, 'Fill', 'msopsidFillStyle', 'The changes to it aren’t shown.'),
        flag(14, 'Shadow', 'msopsidShadowStyle', 'The changes to it aren’t shown.'),
        flag(15, 'WordArt', 'msopsidWordArt', 'The changes to it aren’t shown.'),
        flag(16, 'Picture', 'msopsidPicture', 'The changes to it aren’t shown.'),
        flag(17, 'Turned', 'msopsidOrientation', 'The change to it isn’t shown.'),
        flag(18, 'Text box', 'msopsidTextSetting', 'The changes to it aren’t shown.'),
        flag(20, 'Size', 'msopsidSize', 'The change to it isn’t shown.'),
        flag(22, 'Ruler', 'ruler', 'The changes to it aren’t shown.'),
    ],
    9: [flag(2, 'Words', 'wordList', 'The changes to them aren’t shown.')],
    10: [flag(2, 'Words', 'wordList', 'The changes to them aren’t shown.')],
    22: [
        flag(0, 'Table added', 'addTable', 'It isn’t shown.'),
        flag(1, 'Table deleted', 'deleteTable', 'It isn’t shown.'),
        flag(2, 'Table changed', 'modifiedTable', 'The changes to it aren’t shown.'),
        flag(3, 'Order', 'position', 'The change of what’s in front isn’t shown.'),
    ],
};

const SLIDE_FLAGS: BitPart[] = [
    flag(0, 'Master’s objects', 'fMasterObjects', 'It shows the shapes on its master.'),
    flag(1, 'Master’s colors', 'fMasterScheme', 'It uses its master’s color scheme.'),
    flag(2, 'Master’s background', 'fMasterBackground', 'It uses its master’s background.'),
];

/** An embedded object's storage: a compound file of its own, usually compressed. */
const storage: NonNullable<RecordKind[3]> = (r, deck, c) => {
    if (c.instance !== 1) {
        r.bytes('Object', 'oleStgUncompressed', c.end - r.at, 'The object’s data: a compound file of its own. It’s in this file’s entries.');
        return 'Not compressed';
    }
    const size = r.u32('Size unpacked', 'decompressedSize', { note: 'How many bytes the object is once unpacked.', show: bytesLabel });
    if (c.end > r.at)
        r.push({
            name: 'Object, compressed',
            offset: r.at,
            length: c.end - r.at,
            value: bytesLabel(c.end - r.at),
            note: 'The object’s data, a compound file of its own, compressed with zlib. It’s in this file’s entries, unpacked.',
            term: 'oleStgCompressed',
            children: zlibFields(r.data, r.at, c.end - r.at, deck.steps),
        });
    r.at = c.end;
    return bytesLabel(size);
};

/** A string's meaning, by the record it's in and its instance. */
const STRINGS: Record<number, Record<number, [term: string, name: string, note: string]>> = {
    0x0fd9: {
        0: ['UserDateAtom', 'Date', 'The date to show, when it isn’t today’s.'],
        1: ['HeaderAtom', 'Header', 'The text at the top of each page.'],
        2: ['FooterAtom', 'Footer', 'The text at the bottom of each slide or page.'],
    },
    0x07e6: {
        0: ['SoundNameAtom', 'Name', 'The sound’s name.'],
        1: ['SoundExtensionAtom', 'File type', 'What kind of file the sound was.'],
        2: ['SoundIdAtom', 'Number', 'The number other records name the sound by, as text.'],
        3: ['SoundBuiltinIdAtom', 'PowerPoint’s own sound', 'Which of the sounds that come with PowerPoint it is, as text.'],
    },
    0x177e: Object.fromEntries(
        [
            ['BCTitleAtom', 'Title', 'What the broadcast is called.'],
            ['BCDescriptionAtom', 'Description', 'What it’s about.'],
            ['BCSpeakerAtom', 'Speaker', 'Who speaks.'],
            ['BCContactAtom', 'Contact', 'Whom to ask.'],
            ['BCRexServerNameAtom', 'Encoder', 'The computer that sends the sound and the picture.'],
            ['BCEmailAddressAtom', 'Email address', 'Where the audience can write to.'],
            ['BCEmailNameAtom', 'Email name', 'The name that goes with the address.'],
            ['BCChatUrlAtom', 'Chat address', 'Where the audience can chat.'],
            ['BCArchiveDirAtom', 'Recording’s folder', 'Where the recording is kept.'],
            ['BCNetShowFilesBaseDirAtom', 'NetShow files’ base folder', 'Where NetShow’s files go.'],
            ['BCNetShowFilesDirAtom', 'NetShow files’ folder', 'The folder for this broadcast’s NetShow files.'],
            ['BCNetShowServerNameAtom', 'NetShow server', 'The server that sends the broadcast on.'],
            ['BCPptFilesBaseDirAtom', 'Slides’ base folder', 'Where broadcasts’ slides go.'],
            ['BCPptFilesDirAtom', 'Slides’ folder', 'The folder for this broadcast’s slides.'],
            ['BCPptFilesBaseUrlAtom', 'Slides’ address', 'The web address of the slides.'],
            ['BCUserNameAtom', 'Account', 'The user who broadcasts.'],
            ['BCBroadcastDateTimeAtom', 'Date and time', 'When it is, as text.'],
            ['BCPresentationNameAtom', 'Presentation', 'What the presentation is called.'],
            ['BCAsdFileNameAtom', 'Stream’s description', 'Where the file that describes the stream is.'],
            ['BCEntryIDAtom', 'Calendar entry', 'Which entry of the calendar it is.'],
        ].map((s, i) => [i + 1, s as [string, string, string]])
    ),
    0x177d: { 0: ['FileNameAtom', 'File', 'Where the web page goes.'], 1: ['NamedShowAtom', 'Custom show', 'Which custom show is published.'] },
    0x2ee4: { 0: ['AuthorNameAtom', 'Author', 'Who wrote comments.'] },
    0x2eec: { 0: ['ReviewerNameAtom', 'Reviewer', 'Who made the changes.'] },
    0x138b: {
        1: ['CopyrightAtom', 'Copyright', 'The presentation’s copyright notice.'],
        2: ['KeywordsAtom', 'Keywords', 'Words to find the presentation by.'],
        3: ['ModifyPasswordAtom', 'Password to change it', 'The password PowerPoint asks for before it lets the file be changed, as plain text.'],
    },
    0x0fd0: { 1: ['BookmarkValueAtom', 'Bookmark’s text', 'What the bookmark holds.'] },
    0x138a: { 0: ['TagNameAtom', 'Tag’s name', 'Who the data after is for: ___PPT9 to ___PPT12 are what PowerPoint 2000 to 2007 added, others are add-ins’.'] },
    0x1389: { 0: ['TagNameAtom', 'Tag’s name', 'What the tag is called.'], 1: ['TagValueAtom', 'Tag’s value', 'What it says.'] },
    0x2ee0: {
        0: ['Comment10AuthorAtom', 'Author', 'Who wrote the comment.'],
        1: ['Comment10TextAtom', 'Comment', 'What it says.'],
        2: ['Comment10AuthorInitialAtom', 'Initials', 'The author’s initials.'],
    },
    0x0411: { 0: ['NamedShowNameAtom', 'Name', 'What the custom show is called.'] },
    0x0ff2: { 2: ['MacroNameAtom', 'Macro', 'The macro to run, or the custom show.'] },
    0x0fc8: {
        0: ['KinsokuLeadingAtom', 'Can’t start a line', 'Characters a line mustn’t start with.'],
        1: ['KinsokuFollowingAtom', 'Can’t end a line', 'Characters a line mustn’t end with.'],
    },
    0x0fd7: {
        0: ['FriendlyNameAtom', 'Name', 'The link’s name, as shown.'],
        1: ['TargetAtom', 'Leads to', 'The file or address.'],
        3: ['LocationAtom', 'Place in it', 'Where in the file or the page it leads: for a slide, its ID, its number and its title.'],
    },
    0x0fe4: { 0: ['ScreenTipAtom', 'Tip', 'What’s shown when the mouse is over the link.'] },
    0x3714: { 0: ['ServerIdAtom', 'Slide’s ID on the server', 'Which slide of the library it is.'], 1: ['SlideLibUrlAtom', 'Library’s address', 'Where the slide library is.'] },
};
for (const type of [0x1005, 0x100d, 0x1010]) STRINGS[type] = { 0: ['UncOrLocalPathAtom', 'File', 'Where the sound or movie is: it isn’t in this file.'] };
for (const type of [0x0fcc, 0x0fce, 0x0fee])
    STRINGS[type] = {
        1: ['MenuNameAtom', 'Name in menus', 'What the object is called in menus.'],
        2: ['ProgIDAtom', 'Program', 'The program that made it, by its ProgID.'],
        3: ['ClipboardNameAtom', 'Full name', 'What the object is called in full.'],
    };
for (const type of [0x03ee, 0x03f0, 0x03f8, 0x0fc9])
    STRINGS[type] = { 2: ['TemplateNameAtom', 'Design’s name', 'What the design is called.'], 3: ['SlideNameAtom', 'Name', 'The slide’s name, for macros.'] };

const PRINT_TIPS: BitPart[] = (
    [
        ['Titles’ capitals', 'fDisableCaseStyleTitleRule'],
        ['Text’s capitals', 'fDisableCaseStyleBodyRule'],
        ['Titles’ last period', 'fDisableEndPunctuationTitleRule'],
        ['Text’s last period', 'fDisableEndPunctuationBodyRule'],
        ['Too many bullets', 'fDisableTooManyBulletsRule'],
        ['Small titles', 'fDisableFontSizeTitleRule'],
        ['Small text', 'fDisableFontSizeBodyRule'],
        ['Titles’ lines', 'fDisableNumberOfLinesTitleRule'],
        ['Text’s lines', 'fDisableNumberOfLinesBodyRule'],
        ['Too many fonts', 'fDisableTooManyFontsRule'],
        ['Printing', 'fDisablePrintTip'],
    ] as const
).map(([name, term], i) => flag(i, name, term, 'The Office Assistant doesn’t speak up about it.'));

const linkTarget: NonNullable<RecordKind[3]> = one('Link’s number', 'exHyperlinkId', 'The number actions name the link by.');

export const RECORDS: Record<number, RecordKind> = {
    ...ANIMATIONS,
    0x03e8: ['DocumentContainer', 'Document', 'What the whole presentation shares: its size, fonts, sounds, links, the lists of its slides, and their text as the outline has it.'],
    0x03e9: [
        'DocumentAtom',
        'Document’s settings',
        'The size of the slides and pages, and how they’re numbered.',
        (r, deck) => {
            const says = point(r, 'Slide size', 'slideSize', 'How large the slides are.', ['Width', 'Height']);
            point(r, 'Notes size', 'notesSize', 'How large the pages of notes and handouts are.', ['Width', 'Height']);
            ratio(r, 'Scale when embedded', 'serverZoom', 'How large it’s shown inside another document.');
            r.u32('Notes master', 'notesMasterPersistIdRef', { note: PLACE_NOTE, show: deck.place });
            r.u32('Handout master', 'handoutMasterPersistIdRef', { note: PLACE_NOTE, show: deck.place });
            r.u16('First slide’s number', 'firstSlideNumber', { note: 'Where numbering starts.' });
            const kind = r.pick('Made for', 'slideSizeType', 2, SLIDE_SIZES, 'What the slides are sized for.');
            r.yes('Fonts in the file', 'fSaveWithFonts', 1, 'Whether the fonts it uses are embedded.');
            r.yes('Title slide plain', 'fOmitTitlePlace', 1, 'Whether the title slide leaves out the footer, date and number.');
            r.yes('Right to left', 'fRightToLeft', 1, 'Whether PowerPoint lays its windows out for languages read that way.');
            r.yes('Comments shown', 'fShowComments', 1, 'Whether comments are shown.');
            return `${says}, ${(SLIDE_SIZES[kind] ?? 'unknown').toLowerCase()}`;
        },
    ],
    0x03ea: ['EndDocumentAtom', 'End of the document', 'Marks the end of the document’s records. It holds nothing.'],
    0x03ee: ['SlideContainer', 'Slide', 'One slide: its layout, its shapes with their text, its colors, and how it appears in the show.'],
    0x03ef: [
        'SlideAtom',
        'Slide’s settings',
        'The slide’s layout, and what it takes from its master.',
        (r, deck) => {
            const layout = r.pick('Layout', 'geom', 4, LAYOUTS, 'How the slide’s parts are arranged.');
            r.group(
                'Placeholders',
                'rgPlaceholderTypes',
                () => {
                    const kinds = Array.from({ length: 8 }, (_, i) => r.pick(`Placeholder ${i + 1}`, `rgPlaceholderTypes[${i}]`, 1, PLACEHOLDERS, 'What the layout’s part is for.')).filter((v) => v);
                    return kinds.length ? kinds.map((v) => PLACEHOLDERS[v] ?? `Unknown (${v})`).join(', ') : 'None';
                },
                'What each of the layout’s parts is for.'
            );
            const master = r.u32('Master', 'masterIdRef', { note: 'The master it follows, by its ID. A master has 0.', show: deck.master });
            r.u32('Notes', 'notesIdRef', { note: 'The slide’s notes, by their ID; 0 for none.', show: deck.notesOf });
            r.bits('Takes from its master', 'slideFlags', 2, SLIDE_FLAGS, 'What it shows as its master has it.');
            r.u16('Unused', 'unused', { note: UNUSED });
            return `${LAYOUTS[layout] ?? 'Unknown layout'}${master ? `, follows ${deck.master(master).toLowerCase()}` : ''}`;
        },
    ],
    0x03f0: ['NotesContainer', 'Notes', 'The page of notes for one slide, or the master for them all.'],
    0x03f1: [
        'NotesAtom',
        'Notes’ settings',
        'Which slide the notes are for.',
        (r, deck) => {
            const id = r.u32('Slide', 'slideIdRef', { note: 'The slide’s ID; 0 for the notes master.', show: (v) => (v ? deck.slide(v) : 'None: it’s the notes master') });
            r.bits('Takes from its master', 'slideFlags', 2, SLIDE_FLAGS, 'What it shows as the notes master has it.');
            r.u16('Unused', 'unused', { note: UNUSED });
            return id ? deck.slide(id) : 'The notes master';
        },
    ],
    0x03f2: ['DocumentTextInfoContainer', 'Text’s settings', 'The fonts, and how text looks where nothing else says.'],
    0x03f3: [
        'SlidePersistAtom',
        'Listed page',
        'One slide, page of notes or master: its ID, and where its own record is.',
        (r, deck, c) => {
            const list = deck.listed;
            const term = ['SlidePersistAtom', 'MasterPersistAtom', 'NotesPersistAtom'][list] ?? 'SlidePersistAtom';
            const idTerm = ['slideId', 'masterId', 'notesId'][list] ?? 'slideId';
            const place = r.u32('Its record', 'persistIdRef', { note: PLACE_NOTE, show: deck.place });
            r.bits(
                'Flags',
                'fShouldCollapse, fNonOutlineData',
                4,
                [flag(1, 'Collapsed', 'fShouldCollapse', 'The outline shows only its title.'), flag(2, 'More than text', 'fNonOutlineData', 'It holds more than its placeholders’ text.')],
                'How the outline shows it.'
            );
            r.i32('Texts', 'cTexts', { note: 'How many of its texts follow. Only slides have them.' });
            const id = r.u32('ID', idTerm, { note: 'The ID other records name it by.' });
            r.u32('Reserved', 'reserved3', { note: ZERO });
            c.rename(['Listed slide', 'Listed master', 'Listed notes'][list] ?? 'Listed page', term);
            return `${list === 1 ? deck.master(id) : list === 2 ? `ID ${n(id)}` : deck.slide(id)}: ${deck.place(place).toLowerCase()}`;
        },
    ],
    0x03f8: ['MainMasterContainer', 'Master', 'A master: the look, the colors and the shapes its slides share.'],
    0x03f9: [
        'SlideShowSlideInfoAtom',
        'Transition',
        'How the slide appears in the show.',
        (r, deck) => {
            const kind = r.data[r.at + 9];
            const way = TRANSITIONS[kind]?.[1];
            const time = r.i32('Shown for', 'slideTime', { note: 'How long to wait before the next slide, in milliseconds, when it goes on by itself.', show: milliseconds });
            r.u32('Sound', 'soundIdRef', { note: 'The sound played with it, by its number.', show: deck.sound });
            const direction = r.u8('Direction', 'effectDirection', { note: 'Which variant of the transition. What it means depends on the transition.', show: (v) => way?.[v] ?? n(v) });
            r.u8('Transition', 'effectType', { note: 'How it takes the place of the slide before.', show: (v) => TRANSITIONS[v]?.[0] ?? `Unknown (${v})` });
            const flags = r.bits(
                'Show',
                'fManualAdvance to fCursorVisible',
                2,
                [
                    flag(0, 'Goes on at a click', 'fManualAdvance', 'A click shows the next slide.'),
                    flag(2, 'Hidden', 'fHidden', 'The show leaves it out.'),
                    flag(4, 'With a sound', 'fSound', 'The sound above is played.'),
                    flag(6, 'Sound repeats', 'fLoopSound', 'The sound goes on until the next one.'),
                    flag(8, 'Stops sounds', 'fStopSound', 'A sound that’s playing stops.'),
                    flag(10, 'Goes on by itself', 'fAutoAdvance', 'The next slide comes after the time above.'),
                    flag(12, 'Pointer shown', 'fCursorVisible', 'The mouse pointer is shown.'),
                ],
                'What happens while the slide is shown.'
            );
            r.pick('Speed', 'speed', 1, SPEEDS, 'How long the transition takes.');
            r.bytes('Unused', 'unused', 3, UNUSED);
            return `${kind === 0 && !direction ? 'None' : `${TRANSITIONS[kind]?.[0] ?? 'Unknown'}${way?.[direction] ? `, ${way[direction].toLowerCase()}` : ''}`}${flags & 4 ? ', hidden' : ''}${flags & 0x400 ? `, for ${milliseconds(time)}` : ''}`;
        },
    ],
    0x03fa: ['SlideViewInfoContainer', 'Slide view', 'How the author’s window showed the slides, or the notes.', (_r, _d, c) => (c.instance ? 'Notes' : 'Slides')],
    0x03fb: [
        'GuideAtom',
        'Guide',
        'A line shapes can be lined up with.',
        (r) => {
            const upright = r.pick('Direction', 'type', 4, { 0: 'Horizontal', 1: 'Vertical' }, 'Which way it runs.');
            return `${upright ? 'Vertical' : 'Horizontal'}, at ${inches(r.i32('Place', 'pos', { note: 'How far it is from the top or the left, in 576ths of an inch.', show: inches }))}`;
        },
    ],
    0x03fd: ['ZoomViewInfoAtom', 'Zoom', 'How large the view was, and which part it showed.', viewInfo],
    0x03fe: [
        'SlideViewInfoAtom',
        'Snapping',
        'What shapes stick to while they’re moved.',
        (r) => {
            r.u8('Unused', 'unused', { note: UNUSED });
            r.yes('To the grid', 'fSnapToGrid', 1, 'Whether shapes stick to the grid.');
            r.yes('To shapes', 'fSnapToShape', 1, 'Whether shapes stick to other shapes’ edges.');
        },
    ],
    0x03ff: ['VBAInfoContainer', 'Macros', 'Where the presentation’s macros are.'],
    0x0400: [
        'VBAInfoAtom',
        'Macros’ place',
        'Which object holds the macros.',
        (r, deck) => {
            const place = r.u32('Its object', 'persistIdRef', { note: PLACE_NOTE, show: deck.place });
            const has = r.yes('Has macros', 'fHasMacros', 4, 'Whether the object holds a macro project.');
            r.u32('Version', 'version', { note: 'The version of VBA that made it: always 2.' });
            return has ? deck.place(place) : 'None';
        },
    ],
    0x0401: [
        'SlideShowDocInfoAtom',
        'Slide show',
        'How the show runs.',
        (r) => {
            colorIndex(r, 'Pen’s color', 'penColor', 'The color of the pen the speaker draws with.');
            r.i32('Starts over after', 'restartTime', { note: 'How long a show nobody touches waits before it starts over, in milliseconds.', show: milliseconds });
            r.i16('From slide', 'startSlide', { note: 'The first slide to show, counting from 1, when only some are shown.' });
            r.i16('To slide', 'endSlide', { note: 'The last slide to show, when only some are shown.' });
            wide(r, 'Custom show', 'namedShow', 64, 'Which custom show to run, when it’s one of them.');
            const v = r.bits(
                'Settings',
                'fAutoAdvance to fHideScrollBar',
                2,
                [
                    flag(0, 'By the clock', 'fAutoAdvance', 'It goes on after each slide’s time.'),
                    flag(1, 'Without animations', 'fWillSkipBuilds', 'Animations are left out.'),
                    flag(2, 'Some slides', 'fUseSlideRange', 'Only the slides from the first to the last above are shown.'),
                    flag(3, 'A custom show', 'fDocUseNamedShow', 'Only the custom show’s slides are shown.'),
                    flag(4, 'In a window', 'fBrowseMode', 'It’s shown in a window, for one person to read.'),
                    flag(5, 'For a kiosk', 'fKioskMode', 'It fills the screen and can’t be stopped with a click.'),
                    flag(6, 'Without narration', 'fWillSkipNarration', 'The recorded voice is left out.'),
                    flag(7, 'Over and over', 'fLoopContinuously', 'After the last slide, it starts again.'),
                    flag(8, 'No scroll bar', 'fHideScrollBar', 'In a window, it has no scroll bar.'),
                ],
                'What’s shown, and how.'
            );
            r.u16('Unused', 'unused', { note: UNUSED });
            return v & 0x20 ? 'For a kiosk' : v & 0x10 ? 'In a window' : 'Full screen';
        },
    ],
    0x0402: ['SummaryContainer', 'Bookmarks for properties', 'Texts tied to the file’s properties.'],
    0x0406: [
        'DocRoutingSlipAtom',
        'Routing slip',
        'Whom the file was to be sent to, one after another or all at once.',
        (r, _deck, c) => {
            const NAMES: Record<number, string> = { 1: 'From', 2: 'To', 3: 'Subject', 4: 'Message' };
            r.u32('Size', 'length', { note: 'How many bytes the slip takes.', show: bytesLabel });
            r.u32('Unused', 'unused1', { note: UNUSED });
            const count = r.u32('Recipients', 'recipientCount', { note: 'How many it’s sent to.' });
            r.u32('Now with', 'currentRecipient', { note: 'Whose turn it is, counting from 1.' });
            r.bits(
                'Settings',
                'fOneAfterAnother to fCycleCompleted',
                4,
                [
                    flag(0, 'One after another', 'fOneAfterAnother', 'Each recipient sends it on to the next.'),
                    flag(1, 'Comes back', 'fReturnWhenDone', 'It’s sent back at the end.'),
                    flag(2, 'Tracked', 'fTrackStatus', 'The sender is told of each step.'),
                    flag(4, 'On its way', 'fDocumentRouted', 'It has been sent.'),
                    flag(5, 'Done', 'fCycleCompleted', 'Everyone has had it.'),
                ],
                'How it’s sent.'
            );
            r.u32('Unused', 'unused2', { note: UNUSED });
            for (let i = 0; r.at + 5 <= c.end && i < 10_000; i++) {
                const kind = r.u16At(r.at);
                if (!NAMES[kind]) break;
                r.group(
                    NAMES[kind],
                    'DocRoutingSlipString',
                    () => {
                        r.pick('Kind', 'stringType', 2, NAMES, 'What the text is.');
                        const size = r.u16('Size', 'stringLength', { note: 'How many bytes the text takes, less 1.' }) + 1;
                        return r.fixed('Text', 'string', Math.min(size, c.end - r.at), 'What it says.');
                    },
                    'One text of the slip.'
                );
            }
            return plural(count, 'recipient');
        },
    ],
    0x0407: ['OutlineViewInfoContainer', 'Outline view', 'How the author’s window showed the outline.'],
    0x0408: ['SorterViewInfoContainer', 'Slide sorter', 'How the author’s window showed all the slides together.'],
    0x0409: ['ExObjListContainer', 'Links and objects', 'What the slides refer to: links, embedded objects, controls, sounds and movies.'],
    0x040a: ['ExObjListAtom', 'Next number', 'Where the numbers for new links and objects go on.', one('Highest number', 'exObjIdSeed', 'No link’s or object’s number is higher.')],
    0x040b: ['DrawingGroupContainer', 'Drawings’ shared part', 'What the drawings on all slides share, such as the list of their pictures.'],
    0x040c: ['DrawingContainer', 'Drawing', 'The page’s shapes, with their text.'],
    0x040d: [
        'GridSpacing10Atom',
        'Grid',
        'How far apart the grid’s lines are.',
        (r) => {
            // 0x5AB8 is a millimeter, so an inch is 0x90000.
            const show = (v: number) => `${numberText(Number((v / 0x90000).toPrecision(4)))} in`;
            r.i32('Across', 'x', { note: 'In grid units: 589,824 to the inch.', show });
            return show(r.i32('Down', 'y', { note: 'In grid units: 589,824 to the inch.', show }));
        },
    ],
    0x040e: ['RoundTripThemeAtom', 'Theme for PowerPoint 2007', 'The page’s theme as a .pptx has it, so nothing is lost when a newer PowerPoint opens the file again.', packaged('data', 'The theme')],
    0x040f: [
        'RoundTripColorMappingAtom',
        'Color names for PowerPoint 2007',
        'Which of the theme’s colors each kind of thing uses.',
        xml('colorMapping', 'The clrMap element of a .pptx: which theme color backgrounds, text and accents use.'),
    ],
    0x0410: ['NamedShowsContainer', 'Custom shows', 'Shows made of some of the slides, each with a name.'],
    0x0411: ['NamedShowContainer', 'Custom show', 'One of them: its name, then its slides.'],
    0x0412: [
        'NamedShowSlidesAtom',
        'Its slides',
        'The slides it shows, in order.',
        (r, deck, c) =>
            plural(
                fill(r, deck, c.end, 4, (i) => (r.u32(`Slide ${n(i)}`, `rgSlideIdRef[${i - 1}]`, { note: 'A slide, by its ID.', show: deck.slide }), null)),
                'slide'
            ),
    ],
    0x0413: ['NotesTextViewInfoContainer', 'Notes pane', 'How the author’s window showed the notes’ text.'],
    0x0414: ['NormalViewSetInfoContainer', 'Panes', 'How the author’s window was divided.'],
    0x0415: [
        'NormalViewSetInfoAtom',
        'Panes’ sizes',
        'How much of the window each pane took.',
        (r) => {
            ratio(r, 'Side pane’s width', 'leftPortion', 'How much of the window’s width the pane at the side takes.');
            ratio(r, 'Slide pane’s height', 'topPortion', 'How much of the window’s height the slide takes, above the notes.');
            r.pick('Side pane', 'vertBarState', 1, PANES, 'Whether the bar beside it is at one end.');
            r.pick('Notes pane', 'horizBarState', 1, PANES, 'Whether the bar above it is at one end.');
            r.yes('Slide only', 'fPreferSingleSet', 1, 'Whether only the slide is shown.');
            r.bits(
                'Bars',
                'fHideThumbnails, fBarSnapped',
                1,
                [flag(0, 'Outline at the side', 'fHideThumbnails', 'The side pane shows the outline, not small slides.'), flag(1, 'Bar snaps', 'fBarSnapped', 'The bar stops at certain places.')],
                'More about the panes.'
            );
        },
    ],
    0x041c: [
        'RoundTripOriginalMainMasterId12Atom',
        'Master’s ID in PowerPoint 2007',
        'Which master of the .pptx this one was.',
        one('Master’s ID', 'mainMasterId', 'The ID the .pptx gives the master.'),
    ],
    0x041d: [
        'RoundTripCompositeMasterId12Atom',
        'Merged master',
        'Which master of the .pptx this layout was merged with.',
        one('Master’s ID', 'compositeMasterId', 'The ID the .pptx gives the master.'),
    ],
    0x041e: ['RoundTripContentMasterInfo12Atom', 'Layout for PowerPoint 2007', 'One of the master’s slide layouts as a .pptx has it.', packaged('data', 'The slide layout')],
    0x041f: ['RoundTripShapeId12Atom', 'Shape’s ID in PowerPoint 2007', 'Which shape of the .pptx this one was.', one('Shape’s ID', 'shapeId', 'The ID the .pptx gives the shape.')],
    0x0420: [
        'RoundTripHFPlaceholder12Atom',
        'Footer placeholder',
        'Which part of the header or footer the shape was in PowerPoint 2007.',
        (r) => PLACEHOLDERS[r.pick('Placeholder', 'placeholderId', 1, PLACEHOLDERS, 'What the shape is for.')],
    ],
    0x0422: [
        'RoundTripContentMasterId12Atom',
        'Layout in PowerPoint 2007',
        'Which slide layout of the .pptx the slide used.',
        (r) => {
            const id = r.u32('Master’s ID', 'mainMasterId', { note: 'The ID the .pptx gives the layout’s master.' });
            const layout = r.u16('Layout', 'contentMasterInstanceId', { note: 'Which of the master’s layouts it is: the instance of the layout’s record.' });
            r.u16('Unused', 'unused', { note: UNUSED });
            return `Master ${n(id)}, layout ${n(layout)}`;
        },
    ],
    0x0423: ['RoundTripOArtTextStyles12Atom', 'Text styles for PowerPoint 2007', 'How the master’s text looks, as a .pptx has it.', packaged('data', 'The text styles')],
    0x0424: [
        'RoundTripHeaderFooterDefaults12Atom',
        'New slides’ footers',
        'What new slides have in their footer.',
        (r) => {
            r.bits(
                'New slides have',
                'fIncludeDate to fIncludeSlideNumber',
                1,
                [
                    flag(0, 'A date', 'fIncludeDate', 'The date is included.'),
                    flag(1, 'A footer', 'fIncludeFooter', 'The footer’s text is included.'),
                    flag(2, 'A header', 'fIncludeHeader', 'The header’s text is included.'),
                    flag(3, 'A number', 'fIncludeSlideNumber', 'The slide’s number is included.'),
                ],
                'What’s put on new slides.'
            );
        },
    ],
    0x0425: [
        'RoundTripDocFlags12Atom',
        'Picture setting',
        'A setting PowerPoint 2007 added.',
        (r) =>
            void r.bits(
                'Settings',
                'fCompressPicturesOnSave',
                1,
                [flag(0, 'Pictures compressed', 'fCompressPicturesOnSave', 'Pictures are compressed each time it’s saved.')],
                'What’s done when the file is saved.'
            ),
    ],
    0x0426: [
        'RoundTripShapeCheckSumForCustomLayouts12Atom',
        'Shape’s checks',
        'Numbers that tell whether an older version of PowerPoint changed the shape.',
        (r) => {
            r.u32('Shape’s check', 'shapeCheckSum', { note: 'Made from the shape’s properties.', hex: true });
            r.u32('Text’s check', 'textCheckSum', { note: 'Made from the shape’s text.', hex: true });
        },
    ],
    0x0427: ['RoundTripNotesMasterTextStyles12Atom', 'Notes’ text styles for PowerPoint 2007', 'How the notes’ text looks, as a .pptx has it.', packaged('data', 'The text styles')],
    0x0428: ['RoundTripCustomTableStyles12Atom', 'Table styles for PowerPoint 2007', 'The looks tables can have, as a .pptx has them.', packaged('data', 'The table styles')],
    0x07d0: ['DocInfoListContainer', 'Document’s other information', 'How the author’s windows looked, where the macros are, and what later versions added.'],
    0x07d5: ['FontCollectionContainer', 'Fonts', 'The fonts the text uses. Other records name one by its place here, counting from 0.'],
    0x07d6: ['FontCollection10Container', 'More fonts', 'Fonts PowerPoint 2002 added, named by their place here.'],
    0x07e3: ['BookmarkCollectionContainer', 'Bookmarks', 'Texts tied to the file’s properties.'],
    0x07e4: ['SoundCollectionContainer', 'Sounds', 'The sounds kept in the file.'],
    0x07e5: ['SoundCollectionAtom', 'Next number', 'Where the numbers for new sounds go on.', one('Highest number', 'soundIdSeed', 'No sound’s number is higher.')],
    0x07e6: ['SoundContainer', 'Sound', 'One sound: its name, kind and number, then the sound itself.'],
    0x07e7: ['SoundDataBlob', 'Sound’s data', 'The sound itself.', (r, _d, c) => void r.bytes('Sound', 'data', c.end - r.at, 'The sound’s file, whole. It’s in this file’s entries, to play.')],
    0x07e9: ['BookmarkSeedAtom', 'Next number', 'Where the numbers for new bookmarks go on.', one('Highest number', 'bookmarkIdSeed', 'No bookmark’s number is higher.')],
    0x07f0: [
        'SlideSchemeColorSchemeAtom',
        'Color scheme',
        'The 8 colors the page’s text, lines and fills are picked from.',
        (r, _d, c) => {
            const colors = SCHEME_COLORS.map((name, i) => r.color(name, `rgSchemeColor[${i}]`, 'One of the scheme’s colors.'));
            if (c.instance === 6) c.rename('Color scheme to pick', 'SchemeListElementColorSchemeAtom');
            return colors.join(' ');
        },
    ],
    0x07f8: ['BlipCollection9Container', 'Bullets’ pictures', 'Pictures used as bullets. Paragraphs name one by its place, counting from 0.'],
    0x07f9: [
        'BlipEntityAtom',
        'Bullet’s picture',
        'One picture used as a bullet.',
        (r, deck, c) => {
            r.pick('Kind', 'winBlipType', 1, { 2: 'EMF', 3: 'WMF', 4: 'PICT', 5: 'JPEG', 6: 'PNG', 7: 'DIB' }, 'What format the picture is best in on Windows.');
            r.u8('Unused', 'unused', { note: UNUSED });
            for (const f of readOfficeArt(r.data, r.at, c.end, deck.budget, 0, deck.art)) r.push(f);
            r.at = c.end;
        },
    ],
    0x0bc1: [
        'ExObjRefAtom',
        'Shape’s object',
        'The shape shows an embedded object, a sound or a movie.',
        one('Object', 'exObjIdRef', 'Which of the presentation’s objects, by its number.', (v, deck) => deck.object(v)),
    ],
    0x0bc3: [
        'PlaceholderAtom',
        'Placeholder',
        'The shape fills a part of the slide’s layout.',
        (r) => {
            r.i32('Which one', 'position', { note: 'Its number among the slide’s placeholders; -1 when it was moved off the layout.' });
            const kind = r.pick('For', 'placementId', 1, PLACEHOLDERS, 'What the part is for.');
            r.pick('Size', 'size', 1, PLACEHOLDER_SIZES, 'How much of the text area it takes.');
            r.u16('Unused', 'unused', { note: UNUSED });
            return PLACEHOLDERS[kind] ?? 'Unknown';
        },
    ],
    0x0bdb: [
        'ShapeFlagsAtom',
        'Shape’s flag',
        'Something about the shape.',
        (r) => void r.bits('Flags', 'fAlwaysOnTop', 1, [flag(0, 'Always in front', 'fAlwaysOnTop', 'It’s drawn over all other shapes.')], 'Something about the shape.'),
    ],
    0x0bdc: [
        'ShapeFlags10Atom',
        'Shape’s flag (2002)',
        'Something PowerPoint 2002 added about the shape.',
        (r) => void r.bits('Flags', 'fIsPhotoAlbumPicture', 1, [flag(2, 'Album’s photo', 'fIsPhotoAlbumPicture', 'It’s a photo of the photo album.')], 'Something about the shape.'),
    ],
    0x0bdd: [
        'RoundTripNewPlaceholderId12Atom',
        'Placeholder in PowerPoint 2007',
        'What the shape fills, when only PowerPoint 2007 knows it.',
        (r) => PLACEHOLDERS[r.pick('For', 'newPlaceholderId', 1, PLACEHOLDERS, 'What the part is for.')],
    ],
    0x0f9e: [
        'OutlineTextRefAtom',
        'Text in the outline',
        'The shape’s text is with the slide’s in the document’s list, not here.',
        one('Which text', 'index', 'Which of the slide’s texts there, counting from 0.', (v) => `Text ${n(v + 1)} of the slide’s`),
    ],
    0x0f9f: [
        'TextHeaderAtom',
        'Kind of text',
        'What the text after it is for.',
        (r, deck) => {
            deck.textLength = 0;
            return TEXT_TYPES[r.pick('Kind', 'textType', 4, TEXT_TYPES, 'Which of the master’s styles it follows.')];
        },
    ],
    0x0fa0: [
        'TextCharsAtom',
        'Text',
        'The text, in UTF-16.',
        (r, deck, c) => {
            deck.textLength = (c.end - r.at) >> 1;
            return quoted(wide(r, 'Text', 'textChars', c.end - r.at, 'Each paragraph ends in a carriage return; a vertical tab starts a new line in one.'));
        },
    ],
    0x0fa1: [
        'StyleTextPropAtom',
        'Text’s formatting',
        'How the text looks where it isn’t as the master has it: runs of paragraphs, then runs of characters.',
        (r, deck, c) => {
            // Both lists cover the text and one character more, its last paragraph's end.
            let covered = 0;
            let i = 0;
            while (covered <= deck.textLength && r.at + 10 <= c.end && deck.budget.open) covered += Math.max(1, run(r, deck, ++i, c.end, 'TextPFRun', true));
            const runs = fill(r, deck, c.end, 8, (k) => {
                run(r, deck, k, c.end, 'TextCFRun', false);
                return null;
            });
            return `${plural(i, 'paragraph run')}, ${plural(runs, 'character run')}`;
        },
    ],
    0x0fa2: [
        'MasterTextPropAtom',
        'Levels of the master’s text',
        'Which level each paragraph of a master’s text shows.',
        (r, deck, c) =>
            plural(
                fill(r, deck, c.end, 6, (i) =>
                    r.group(
                        `Run ${n(i)}`,
                        'MasterTextPropRun',
                        () => {
                            const count = r.u32('Characters', 'count', { note: 'How many characters it’s for.' });
                            return `${plural(count, 'character')}, level ${n(r.u16('Level', 'indentLevel', { note: 'Which level they show, counting from 0.' }) + 1)}`;
                        },
                        'Some characters, and their level.'
                    )
                ),
                'run'
            ),
    ],
    0x0fa3: ['TextMasterStyleAtom', 'Master’s text style', 'How one kind of text looks, level by level. Its instance says which kind.', masterStyle(styleLevel)],
    0x0fa4: ['TextCFExceptionAtom', 'Usual look of characters', 'How letters look where nothing else says.', (r, deck) => characterFormat(r, deck)],
    0x0fa5: [
        'TextPFExceptionAtom',
        'Usual look of paragraphs',
        'How paragraphs look where nothing else says.',
        (r, deck, c) => {
            r.u16('Reserved', 'reserved', { note: ZERO });
            return paragraphFormat(r, deck, c.end);
        },
    ],
    0x0fa6: ['TextRulerAtom', 'Text’s ruler', 'The text box’s own tab stops and indents.', (r, _d, c) => textRuler(r, c.end)],
    0x0fa7: [
        'TextBookmarkAtom',
        'Bookmark in the text',
        'A part of the text tied to one of the file’s properties.',
        (r) => {
            const from = r.i32('From character', 'begin', { note: 'Where it starts, counting from 0.' });
            const to = r.i32('To character', 'end', { note: 'Where it ends.' });
            r.u32('Bookmark', 'bookmarkID', { note: 'Which bookmark, by its number.' });
            return `Characters ${n(from)} to ${n(to)}`;
        },
    ],
    0x0fa8: [
        'TextBytesAtom',
        'Text',
        'The text, a byte to a character: all its characters are among Unicode’s first 256.',
        (r, deck, c) => {
            const text = narrowText(r.data.subarray(r.at, c.end));
            deck.textLength = text.length;
            if (text)
                r.push({
                    name: 'Text',
                    offset: r.at,
                    length: text.length,
                    value: glimpse(text) || '(spaces)',
                    note: 'Each paragraph ends in a carriage return; a vertical tab starts a new line in one.',
                    term: 'textBytes',
                });
            r.at = c.end;
            return quoted(glimpse(text));
        },
    ],
    0x0fa9: ['TextSIExceptionAtom', 'Usual language', 'The language and spelling of text where nothing else says.', (r, _d, c) => textProperties(r, c.end)],
    0x0faa: [
        'TextSpecialInfoAtom',
        'Text’s languages',
        'The language of each part of the text, and what the spelling checker found.',
        (r, deck, c) =>
            plural(
                fill(r, deck, c.end, 8, (i) =>
                    r.group(
                        `Run ${n(i)}`,
                        'TextSIRun',
                        () => {
                            const count = r.u32('Characters', 'count', { note: 'How many characters it’s for, from where the last run ended.' });
                            return `${plural(count, 'character')}: ${textProperties(r, c.end)}`;
                        },
                        'Some characters, and their language.'
                    )
                ),
                'run'
            ),
    ],
    0x0fab: ['DefaultRulerAtom', 'Usual ruler', 'The tab stops and indents of text boxes that have none.', (r, _d, c) => textRuler(r, c.end)],
    0x0fac: [
        'StyleTextProp9Atom',
        'Text’s formatting (2000)',
        'What PowerPoint 2000 added to the text’s look. The text’s own runs say which of these goes with them.',
        (r, deck, c) =>
            plural(
                fill(r, deck, c.end, 12, (i) =>
                    r.group(
                        `Run ${n(i - 1)}`,
                        'StyleTextProp9',
                        () => {
                            r.group('Paragraphs', 'pf9', () => paragraphFormat9(r), 'Pictures as bullets, and numbering.');
                            r.group('Characters', 'cf9', () => characterFormat9(r), 'What was added for letters.');
                            r.group('Language', 'si', () => textProperties(r, c.end), 'The language, and more.');
                        },
                        'What goes with one kind of run.'
                    )
                ),
                'run'
            ),
    ],
    0x0fad: ['TextMasterStyle9Atom', 'Master’s text style (2000)', 'What PowerPoint 2000 added to how one kind of text looks.', masterStyle(styleLevel9)],
    0x0fae: ['OutlineTextProps9Container', 'Outline’s formatting (2000)', 'What PowerPoint 2000 added to the look of the outline’s texts.'],
    0x0faf: outlineHeader,
    0x0fb0: [
        'TextDefaults9Atom',
        'Usual look (2000)',
        'What PowerPoint 2000 added to how text looks where nothing else says.',
        (r) => {
            r.group('Characters', 'cf9', () => characterFormat9(r), 'What was added for letters.');
            r.group('Paragraphs', 'pf9', () => paragraphFormat9(r), 'What was added for paragraphs.');
        },
    ],
    0x0fb1: [
        'StyleTextProp10Atom',
        'Text’s formatting (2002)',
        'What PowerPoint 2002 added to the text’s look.',
        (r, deck, c) =>
            plural(
                fill(r, deck, c.end, 4, (i) => r.group(`Run ${n(i - 1)}`, 'TextCFException10', () => characterFormat10(r), 'What goes with one kind of run.')),
                'run'
            ),
    ],
    0x0fb2: ['TextMasterStyle10Atom', 'Master’s text style (2002)', 'What PowerPoint 2002 added to how one kind of text looks.', masterStyle(styleLevel10)],
    0x0fb3: ['OutlineTextProps10Container', 'Outline’s formatting (2002)', 'What PowerPoint 2002 added to the look of the outline’s texts.'],
    0x0fb4: ['TextDefaults10Atom', 'Usual look (2002)', 'What PowerPoint 2002 added to how text looks where nothing else says.', (r) => characterFormat10(r)],
    0x0fb5: ['OutlineTextProps11Container', 'Outline’s properties (2003)', 'What PowerPoint 2003 added to the outline’s texts.'],
    0x0fb6: [
        'StyleTextProp11Atom',
        'Text’s properties (2003)',
        'What PowerPoint 2003 added to the text: smart tags.',
        (r, deck, c) =>
            plural(
                fill(r, deck, c.end, 4, (i) => r.group(`Run ${n(i - 1)}`, 'StyleTextProp11', () => textProperties(r, c.end), 'What goes with one kind of run.')),
                'run'
            ),
    ],
    0x0fb7: [
        'FontEntityAtom',
        'Font',
        'One of the fonts: its name, and what to use when it isn’t installed.',
        (r, _d, c) => {
            const name = wide(r, 'Name', 'lfFaceName', 64, 'The font’s name, 31 characters at most.');
            r.u8('Character set', 'lfCharSet', { note: 'Which characters it’s for: 0 for Western, 2 for symbols, 128 for Japanese and so on.' });
            r.bits('Embedded', 'fEmbedSubsetted', 1, [flag(0, 'Only what’s used', 'fEmbedSubsetted', 'Only the characters the slides use are embedded.')], 'How much of it is in the file.');
            r.bits(
                'Kind',
                'rasterFontType to fNoFontSubstitution',
                1,
                [
                    flag(0, 'Bitmap', 'rasterFontType', 'It’s drawn in pixels.'),
                    flag(1, 'Printer’s', 'deviceFontType', 'It’s in a printer.'),
                    flag(2, 'TrueType', 'truetypeFontType', 'It’s drawn in outlines.'),
                    flag(3, 'Never replaced', 'fNoFontSubstitution', 'PowerPoint doesn’t use another when it’s missing.'),
                ],
                'What kind of font it is.'
            );
            r.bits(
                'Pitch and family',
                'lfPitchAndFamily',
                1,
                [
                    [0, 2, 'Pitch', 'pitch', 'Whether its letters are all as wide.', { 0: 'Not said', 1: 'Fixed', 2: 'Varies' }],
                    [4, 4, 'Family', 'family', 'What kind of letters it has.', { 0: 'Not said', 1: 'Serif', 2: 'Sans serif', 3: 'Fixed width', 4: 'Script', 5: 'Decorative' }],
                ],
                'What to use in its place when it’s missing.'
            );
            return `${n(c.instance)}: ${quoted(name)}`;
        },
    ],
    0x0fb8: [
        'FontEmbedDataBlob',
        'Font’s data',
        'The font itself, or a style of it.',
        (r, _d, c) => {
            r.bytes('Font', 'data', c.end - r.at, 'The font, as Windows embeds fonts in documents: compressed and scrambled.');
            return { 0: 'Regular', 1: 'Bold', 2: 'Italic', 3: 'Bold italic' }[c.instance];
        },
    ],
    0x0fba: [
        'CString',
        'String',
        'A string. Its instance says what it is.',
        (r, deck, c) => {
            const parent = deck.path[deck.path.length - 1];
            const known = STRINGS[parent]?.[c.instance];
            if (known) c.rename(known[1], known[0]);
            const text = wide(r, 'Text', known ? known[0][0].toLowerCase() + known[0].slice(1).replace(/Atom$/, '') : 'string', c.end - r.at, known?.[2] ?? 'A text, in UTF-16.');
            if (parent === 0x138a) deck.tag = text;
            if (parent === 0x07e6 && c.instance === 3) return BUILTIN_SOUNDS[Number(text)] ?? quoted(text);
            return quoted(text);
        },
    ],
    0x0fc1: [
        'MetafileBlob',
        'Object’s picture',
        'What’s shown where the object is an icon.',
        (r, _d, c) => {
            r.i16('Mapping mode', 'mm', { note: 'How its units turn into a size: a Windows mapping mode. 8 is any size.' });
            r.i16('Width', 'xExt', { note: 'In the mapping mode’s units.' });
            r.i16('Height', 'yExt', { note: 'In the mapping mode’s units.' });
            r.bytes('Metafile', 'data', c.end - r.at, 'The picture, a Windows Metafile without the header a .wmf file has. It’s under Contents, with one added.');
        },
    ],
    0x0fc3: [
        'ExOleObjAtom',
        'Object’s settings',
        'What kind of object it is, and where its data is.',
        (r, deck) => {
            r.pick('Shown as', 'drawAspect', 4, ASPECTS, 'What’s shown on the slide.');
            const kind = r.pick('Kept', 'type', 4, OLE_KINDS, 'Whether its data is in this file.');
            const id = r.u32('Number', 'exObjId', { note: 'The number shapes name it by.' });
            r.pick('Kind', 'subType', 4, OLE_SUBTYPES, 'What made it, when it’s one PowerPoint knows.');
            r.u32('Its data', 'persistIdRef', { note: PLACE_NOTE, show: deck.place });
            r.u32('Unused', 'unused', { note: UNUSED });
            return `${deck.object(id)}, ${(OLE_KINDS[kind] ?? 'unknown').toLowerCase()}`;
        },
    ],
    0x0fc8: ['KinsokuContainer', 'East Asian line breaks', 'Which characters a line can’t start or end with.'],
    0x0fc9: ['HandoutContainer', 'Handout master', 'How printed handouts look around the slides.'],
    0x0fcc: ['ExOleEmbedContainer', 'Embedded object', 'Another program’s data, kept in this file.'],
    0x0fcd: [
        'ExOleEmbedAtom',
        'Embedding',
        'How the object goes with the slide.',
        (r) => {
            r.pick('Colors', 'exColorFollow', 4, { 0: 'Its own', 1: 'The slide’s', 2: 'The slide’s for its text and background' }, 'Whether it takes on the slide’s colors.');
            r.yes('Can’t be locked', 'fCantLockServer', 1, 'Whether its program can’t be kept running.');
            r.yes('Size not told', 'fNoSizeToServer', 1, 'Whether its program needn’t be told its size.');
            r.yes('Word table', 'fIsTable', 1, 'Whether it’s a table made with Word.');
            r.u8('Unused', 'unused', { note: UNUSED });
        },
    ],
    0x0fce: ['ExOleLinkContainer', 'Linked object', 'Another program’s data, kept in another file.'],
    0x0fd1: [
        'ExOleLinkAtom',
        'Linking',
        'When the object is brought up to date.',
        (r, deck) => {
            r.u32('Slide', 'slideIdRef', { note: 'The slide it’s on, by its ID.', show: deck.slide });
            const mode = r.pick('Updated', 'oleUpdateMode', 4, { 0: 'Always', 1: 'Always', 3: 'When asked' }, 'When it’s read again from the other file.');
            r.u32('Unused', 'unused', { note: UNUSED });
            return mode === 3 ? 'When asked' : 'Always';
        },
    ],
    0x0fd0: [
        'BookmarkEntityAtomContainer',
        'Bookmark',
        'One bookmark: its name, and its text.',
        (r, _d, c) => {
            // The container and the record in it have the same number.
            if (c.container) return undefined;
            c.rename('Bookmark’s name', 'BookmarkEntityAtom');
            const id = r.u32('Number', 'bookmarkId', { note: 'The number the text names it by.' });
            return `${n(id)}: ${quoted(wide(r, 'Name', 'bookmarkName', 64, 'The bookmark’s name: the property’s, usually.'))}`;
        },
    ],
    0x0fd2: [
        'KinsokuAtom',
        'Rules',
        'Whose rules for line breaks hold.',
        one('Rules', 'level', 'Whether the usual rules hold, or the characters listed after.', (v) => LINE_BREAKS[v] ?? `Unknown (${n(v)})`),
    ],
    0x0fd3: ['ExHyperlinkAtom', 'Link’s number', 'The number actions name the link by.', linkTarget],
    0x0fd7: ['ExHyperlinkContainer', 'Link', 'Where one of the links leads.'],
    0x0fd8: ['SlideNumberMCAtom', 'Slide’s number', 'A character in the text that stands for the slide’s number.', mark('slide’s number')],
    0x0fd9: [
        'HeadersFootersContainer',
        'Header and footer',
        'What’s at the top and bottom of the slides or pages.',
        (_r, _d, c) => ({ 3: 'For slides', 4: 'For notes and handouts' })[c.instance] ?? 'For this page',
    ],
    0x0fda: [
        'HeadersFootersAtom',
        'What’s shown',
        'Which parts of the header and footer are there.',
        (r) => {
            r.i16('Date’s format', 'formatId', { note: 'How today’s date is written: one of the 14 ways PowerPoint lists, counting from 0.' });
            const v = r.bits(
                'Shown',
                'fHasDate to fHasFooter',
                2,
                [
                    flag(0, 'Date', 'fHasDate', 'A date is shown.'),
                    flag(1, 'Today’s date', 'fHasTodayDate', 'The date is always today’s.'),
                    flag(2, 'A set date', 'fHasUserDate', 'The date is the one written here.'),
                    flag(3, 'Slide number', 'fHasSlideNumber', 'The number is shown.'),
                    flag(4, 'Header', 'fHasHeader', 'The header’s text is shown.'),
                    flag(5, 'Footer', 'fHasFooter', 'The footer’s text is shown.'),
                ],
                'What’s there.'
            );
            const parts = [v & 1 && 'date', v & 8 && 'number', v & 16 && 'header', v & 32 && 'footer'].filter(Boolean).join(', ');
            return parts ? parts[0].toUpperCase() + parts.slice(1) : 'Nothing';
        },
    ],
    0x0fdf: [
        'TextInteractiveInfoAtom',
        'Action’s text',
        'Which part of the text the action before it is for.',
        (r) => {
            const from = r.i32('From character', 'range.begin', { note: 'Where it starts, counting from 0.' });
            return `Characters ${n(from)} to ${n(r.i32('To character', 'range.end', { note: 'Where it ends.' }))}`;
        },
    ],
    0x0fe4: ['ExHyperlink9Container', 'Link’s tip', 'What PowerPoint 2000 added to one of the links.'],
    0x0fe7: ['RecolorInfoAtom', 'Recoloring', 'Colors of a picture that are swapped for others.', recoloring],
    0x0fee: ['ExControlContainer', 'ActiveX control', 'A control on a slide, such as a button that runs code.'],
    0x0ff0: [
        'SlideListWithTextContainer',
        'List of slides',
        'The slides in order, each with its texts as the outline has them.',
        (_r, deck, c) => {
            deck.listed = c.instance;
            if (c.instance === 1) c.rename('List of masters', 'MasterListWithTextContainer');
            if (c.instance === 2) c.rename('List of notes', 'NotesListWithTextContainer');
        },
    ],
    0x0ff1: [
        'AnimationInfoAtom',
        'Animation’s settings',
        'How the shape appears, as PowerPoint 97 animates it.',
        (r, deck) => {
            const kind = r.data[r.at + 21];
            const way = EFFECTS[kind]?.[1];
            colorIndex(r, 'Color after', 'dimColor', 'The color it changes to afterward, when it does.');
            const two = (shift: number, name: string, term: string, note: string): BitPart => [shift, 2, name, term, note, (v) => (v ? 'Yes' : 'No')];
            const flags = r.bits(
                'Settings',
                'fReverse to fAnimateBg',
                4,
                [
                    two(0, 'Last to first', 'fReverse', 'Paragraphs appear from the last to the first.'),
                    two(2, 'By itself', 'fAutomatic', 'It starts without a click.'),
                    two(4, 'With a sound', 'fSound', 'The sound below is played.'),
                    two(6, 'Stops sounds', 'fStopSound', 'A sound that’s playing stops.'),
                    two(8, 'Plays when clicked', 'fPlay', 'A click plays the shape’s sound or movie.'),
                    two(10, 'Show waits', 'fSynchronous', 'The show waits until the sound or movie ends.'),
                    two(12, 'Hidden until played', 'fHide', 'A sound’s icon or a movie isn’t shown until it plays.'),
                    two(14, 'Shape too', 'fAnimateBg', 'The shape appears too, not only its text.'),
                ],
                'When it starts, and what goes with it.',
                (v) => (v & 4 ? 'By itself' : 'At a click')
            );
            r.u32('Sound', 'soundIdRef', { note: 'The sound played with it, by its number.', show: deck.sound });
            const delay = r.i32('Waits', 'delayTime', { note: 'How long before it starts, in milliseconds.', show: milliseconds });
            const order = r.i16('Order', 'orderID', { note: 'Its turn among the slide’s animations. -2 follows the master’s.' });
            r.u16('Slides it plays over', 'slideCount', { note: 'For a sound or movie, how many slides it goes on for.' });
            r.pick('In steps', 'animBuildType', 1, BUILDS, 'Which parts appear one after another.');
            const effect = EFFECTS[r.u8('Effect', 'animEffect', { note: 'How it appears.', show: (v) => EFFECTS[v]?.[0] ?? `Unknown (${v})` })]?.[0] ?? 'Unknown';
            const direction = r.u8('Direction', 'animEffectDirection', { note: 'Which variant of the effect. What it means depends on the effect.', show: (v) => way?.[v] ?? n(v) });
            r.pick('Afterward', 'animAfterEffect', 1, AFTER_EFFECTS, 'What becomes of it.');
            r.pick('Text appears', 'textBuildSubEffect', 1, TEXT_BUILDS, 'How much of the text at a time.');
            r.pick('Object’s action', 'oleVerb', 1, VERBS, 'What an embedded object is told to do, by the place in its list of actions.');
            r.u16('Unused', 'unused', { note: UNUSED });
            return `${n(order)}: ${effect.toLowerCase()}${way?.[direction] ? `, ${way[direction].toLowerCase()}` : ''}, ${flags & 4 ? `by itself after ${milliseconds(delay)}` : 'at a click'}`;
        },
    ],
    0x0ff2: [
        'InteractiveInfoContainer',
        'Action',
        'What happens when the shape or the text is clicked, or the mouse is over it.',
        (_r, _d, c) => (c.instance ? 'When the mouse is over it' : 'When it’s clicked'),
    ],
    0x0ff3: [
        'InteractiveInfoAtom',
        'What it does',
        'What the action does, and where it leads.',
        (r, deck) => {
            r.u32('Sound', 'soundIdRef', { note: 'The sound played with it, by its number.', show: deck.sound });
            const link = r.u32('Link', 'exHyperlinkIdRef', { note: 'Where it leads, by the link’s number in the list of links.', show: deck.link });
            const action = r.pick('Action', 'action', 1, ACTIONS, 'What it does.');
            r.pick('Object’s action', 'oleVerb', 1, VERBS, 'What an embedded object is told to do, by the place in its list of actions.');
            const jump = r.pick('Goes to', 'jump', 1, JUMPS, 'Which slide it goes to.');
            r.bits(
                'Settings',
                'fAnimated to fVisited',
                1,
                [
                    flag(0, 'Shown pressed', 'fAnimated', 'The shape looks pressed for a moment.'),
                    flag(1, 'Stops sounds', 'fStopSound', 'A sound that’s playing stops.'),
                    flag(2, 'Comes back', 'fCustomShowReturn', 'After the custom show, it comes back here.'),
                    flag(3, 'Used', 'fVisited', 'It has been used since the file was opened.'),
                ],
                'What goes with it.'
            );
            r.pick('Link leads to', 'hyperlinkType', 1, LINK_KINDS, 'What kind of place the link leads to.');
            r.bytes('Unused', 'unused', 3, UNUSED);
            return `${ACTIONS[action] ?? 'Unknown'}${action === 3 && jump ? `: ${JUMPS[jump]?.toLowerCase()}` : link ? `: ${deck.link(link)}` : ''}`;
        },
    ],
    0x0ff5: [
        'UserEditAtom',
        'Save',
        'One save of the file: where its directory of objects is, and where the save before it is.',
        (r, deck, c) => {
            r.u32('Last slide viewed', 'lastSlideIdRef', { note: 'The slide the author had open, by its ID.', show: deck.slide });
            r.u16('Program’s build', 'version', { note: 'The build of the program that wrote it. Ignored.' });
            r.u8('Minor version', 'minorVersion', { note: 'The format’s version: always 0.' });
            r.u8('Major version', 'majorVersion', { note: 'The format’s version: always 3.' });
            const before = r.u32('Save before', 'offsetLastEdit', { note: 'Where in the stream the record of the save before is; 0 for the first.', show: (v) => (v ? `At ${n(v)}` : 'None') });
            r.u32('Directory', 'offsetPersistDirectory', { note: 'Where in the stream this save’s directory of objects is.', show: (v) => `At ${n(v)}` });
            r.u32('Document', 'docPersistIdRef', { note: PLACE_NOTE, show: deck.place });
            r.u32('Next number', 'persistIdSeed', { note: 'No object’s number is higher.' });
            r.pick('Last view', 'lastView', 2, VIEWS, 'What the author’s window showed.');
            r.u16('Unused', 'unused', { note: UNUSED });
            if (r.at + 4 <= c.end) r.u32('Encryption', 'encryptSessionPersistIdRef', { note: `How the file is encrypted. ${PLACE_NOTE}`, show: deck.place });
            return before ? `The one before is at ${n(before)}` : 'The first, or a full save';
        },
    ],
    0x0ff7: [
        'DateTimeMCAtom',
        'Date in the text',
        'A character in the text that stands for the date or time.',
        (r) => {
            const at = r.i32('Character', 'position', { note: 'Which character of the text stands for it, counting from 0.' });
            r.u8('Format', 'index', { note: 'How it’s written: one of the 14 ways PowerPoint lists, counting from 0.' });
            r.bytes('Unused', 'unused', 3, UNUSED);
            return n(at);
        },
    ],
    0x0ff8: ['GenericDateMCAtom', 'Footer’s date', 'A character in the text that stands for the date the footer’s settings give.', mark('date')],
    0x0ff9: ['HeaderMCAtom', 'Header in the text', 'A character in the text that stands for the header.', mark('header')],
    0x0ffa: ['FooterMCAtom', 'Footer in the text', 'A character in the text that stands for the footer.', mark('footer')],
    0x0ffb: ['ExControlAtom', 'Control’s slide', 'Which slide the control is on.', one('Slide', 'slideIdRef', 'The slide, by its ID.', (v, deck) => deck.slide(v))],
    0x1004: [
        'ExMediaAtom',
        'Playing',
        'How the sound or movie is played.',
        (r) => {
            const id = r.u32('Number', 'exObjId', { note: 'The number shapes name it by.' });
            r.bits(
                'Settings',
                'fLoop to fNarration',
                2,
                [
                    flag(0, 'Over and over', 'fLoop', 'It starts again when it ends.'),
                    flag(1, 'Goes back', 'fRewind', 'It goes back to its start when it ends.'),
                    flag(2, 'Narration', 'fNarration', 'It’s the show’s recorded voice.'),
                ],
                'How it’s played.'
            );
            r.u16('Unused', 'unused', { note: UNUSED });
            return `Object ${n(id)}`;
        },
    ],
    0x1005: ['ExVideoContainer', 'Movie’s file', 'Which file the movie is in, and how it’s played.'],
    0x1006: ['ExAviMovieContainer', 'AVI movie', 'A movie in a file of its own.'],
    0x1007: ['ExMCIMovieContainer', 'Movie', 'A movie in a file of its own, played by Windows.'],
    0x100d: ['ExMIDIAudioContainer', 'MIDI music', 'Music in a file of its own.'],
    0x100e: ['ExCDAudioContainer', 'CD audio', 'A stretch of an audio CD.'],
    0x100f: ['ExWAVAudioEmbeddedContainer', 'Sound', 'A sound kept in this file.'],
    0x1010: ['ExWAVAudioLinkContainer', 'Sound in a file', 'A sound in a file of its own.'],
    0x1011: ['ExOleObjStg', 'Object’s data', 'What an embedded object, a control or the macros hold: a compound file of its own, inside this one.', storage],
    0x1012: [
        'ExCDAudioAtom',
        'Stretch of the CD',
        'Where on the CD it starts and ends.',
        (r) => {
            const place = (name: string, term: string) => {
                const [track, minute, second, frame] = [0, 1, 2, 3].map((i) => r.u8At(r.at + i));
                const says = `Track ${track}, ${minute}:${String(second).padStart(2, '0')}`;
                r.group(
                    name,
                    term,
                    () => {
                        r.u8('Track', 'track', { note: 'Counting from 1.' });
                        r.u8('Minute', 'minute', { note: 'Into the track.' });
                        r.u8('Second', 'second', { note: 'Into the minute.' });
                        r.u8('Frame', 'frame', { note: 'Into the second, in 75ths.' });
                        return frame ? `${says} and ${plural(frame, 'frame')}` : says;
                    },
                    'A place on the CD.'
                );
                return says;
            };
            const from = place('Start', 'start');
            return `${from} to ${place('End', 'end').toLowerCase()}`;
        },
    ],
    0x1013: [
        'ExWAVAudioEmbeddedAtom',
        'Which sound',
        'Which of the presentation’s sounds it is.',
        (r, deck) => {
            const id = r.u32('Sound', 'soundIdRef', { note: 'The sound, by its number.', show: deck.sound });
            const long = r.i32('Length', 'soundLength', { note: 'How long it plays, in milliseconds.', show: milliseconds });
            return `${deck.sound(id)}, ${milliseconds(long)}`;
        },
    ],
    0x1014: ['AnimationInfoContainer', 'Animation', 'How the shape appears in the show.'],
    0x1015: [
        'RTFDateTimeMCAtom',
        'Date in the text',
        'A character in the text that stands for the date or time, in a format of its own.',
        (r) => {
            const at = r.i32('Character', 'position', { note: 'Which character of the text stands for it, counting from 0.' });
            wide(r, 'Format', 'format', 128, 'How it’s written, as RTF’s date fields give it.');
            return n(at);
        },
    ],
    0x1018: [
        'ExHyperlinkFlagsAtom',
        'Link’s settings',
        'More about the link.',
        (r) =>
            void r.bits(
                'Settings',
                'fInsertHyperlinkDialog to fNamedShowReturnToSlide',
                4,
                [
                    flag(0, 'Made in the dialog', 'fInsertHyperlinkDialog', 'It was made with Insert Hyperlink.'),
                    flag(1, 'To a custom show', 'fLocationIsNamedShow', 'It leads to a custom show.'),
                    flag(2, 'Comes back', 'fNamedShowReturnToSlide', 'After the custom show, it comes back here.'),
                ],
                'More about the link.'
            ),
    ],
    0x1388: ['ProgTagsContainer', 'Tags', 'Data added by later versions of PowerPoint and by add-ins, which older versions keep without knowing it.'],
    0x1389: ['ProgStringTagContainer', 'Text tag', 'A tag with a text.'],
    0x138a: ['ProgBinaryTagContainer', 'Data tag', 'A tag with data: its name, then the data.'],
    0x138b: ['BinaryTagDataBlob', 'Tag’s data', 'What the tag holds. PowerPoint’s own tags hold more records.'],
    0x1770: [
        'PrintOptionsAtom',
        'Printing',
        'What’s printed, and how.',
        (r) => {
            const what = r.pick('Prints', 'printWhat', 1, PRINTED, 'What’s on the pages.');
            r.pick('In', 'colorMode', 1, PRINT_COLORS, 'What becomes of the colors.');
            r.yes('Hidden slides too', 'fPrintHidden', 1, 'Whether slides left out of the show are printed.');
            r.yes('Fitted to the page', 'fScaleToFitPaper', 1, 'Whether slides are made as large as the paper allows.');
            r.yes('With a frame', 'fFrameSlides', 1, 'Whether there’s a line around each slide.');
            return PRINTED[what];
        },
    ],
    0x1772: [
        'PersistDirectoryAtom',
        'Directory of objects',
        'Where the objects this save wrote are: the document, slides, notes, masters and embedded data, each with a number.',
        (r, deck, c) => {
            let count = 0;
            fill(r, deck, c.end, 4, (i) => {
                const head = r.u32At(r.at);
                const first = head & 0xfffff;
                const many = Math.min(head >>> 20, (c.end - r.at - 4) >> 2);
                count += many;
                return r.group(
                    `Run ${n(i)}`,
                    'PersistDirectoryEntry',
                    () => {
                        r.bits(
                            'Which objects',
                            'persistId, cPersist',
                            4,
                            [
                                [0, 20, 'First object', 'persistId', 'The number of the first. The others follow it.'],
                                [20, 12, 'Objects', 'cPersist', 'How many places follow.'],
                            ],
                            'Objects with numbers that follow each other.',
                            () => `${plural(many, 'object')}, from ${n(first)}`
                        );
                        for (let k = 0; k < many; k++) {
                            const old = deck.persist.get(first + k) !== r.u32At(r.at);
                            r.u32(`Object ${n(first + k)}`, `rgPersistOffset[${k}]`, {
                                note: old ? 'Where it starts in the stream. A later save wrote it again.' : 'Where it starts in the stream.',
                                show: (v) => `At ${n(v)}`,
                            });
                        }
                        return many ? `${first === first + many - 1 ? 'Object' : 'Objects'} ${n(first)}${many > 1 ? ` to ${n(first + many - 1)}` : ''}` : 'None';
                    },
                    'Where some objects are.'
                );
            });
            return plural(count, 'object');
        },
    ],
    0x177a: [
        'PresAdvisorFlags9Atom',
        'Assistant’s advice',
        'What the Office Assistant no longer speaks up about.',
        (r) => void r.bits('Turned off', 'fDisableCaseStyleTitleRule to fDisablePrintTip', 4, PRINT_TIPS, 'Advice that’s turned off.'),
    ],
    0x177b: [
        'HTMLDocInfo9Atom',
        'Web page’s settings',
        'How the presentation is saved as a web page.',
        (r) => {
            r.u32('Unused', 'unused1', { note: UNUSED });
            r.u32('Code page', 'encoding', { note: 'How the page’s text is encoded, by Windows’ number.', show: String });
            r.pick('Colors', 'frameColorType', 2, WEB_COLORS, 'The colors of the notes and the outline beside the slides.');
            r.u8('Screen’s size', 'screenSize', { note: 'What size of screen the page is made for, by its place in the list PowerPoint shows.' });
            r.u8('Unused', 'unused2', { note: UNUSED });
            const kind = r.pick('Made for', 'outputType', 1, WEB_BROWSERS, 'Which browsers the page is made for.');
            r.bits(
                'Settings',
                'fShowFrame to fShowSlideAnimation',
                1,
                [
                    flag(0, 'Notes and outline', 'fShowFrame', 'They’re beside the slides.'),
                    flag(1, 'Pictures fit the window', 'fResizeGraphics', 'They change size with it.'),
                    flag(2, 'Files in a folder', 'fOrganizeInFolder', 'What the page needs goes in a folder of its own.'),
                    flag(3, 'Long file names', 'fUseLongFileNames', 'Names can be longer than 8 characters.'),
                    flag(4, 'Drawings as VML', 'fRelyOnVML', 'Shapes are drawn by the browser.'),
                    flag(5, 'Pictures as PNG', 'fAllowPNG', 'Pictures can be PNG files.'),
                    flag(6, 'Animations', 'fShowSlideAnimation', 'Animations and transitions are kept.'),
                ],
                'What’s in the page.'
            );
            r.u16('Unused', 'unused3', { note: UNUSED });
            return WEB_BROWSERS[kind];
        },
    ],
    0x177c: [
        'HTMLPublishInfoAtom',
        'What’s published',
        'Which slides the web page has.',
        (r) => {
            r.i32('From slide', 'startSlide', { note: 'The first slide, when only some are published.' });
            r.i32('To slide', 'endSlide', { note: 'The last slide, when only some are published.' });
            r.pick('Made for', 'outputType', 1, WEB_BROWSERS, 'Which browsers the page is made for.');
            r.bits(
                'Settings',
                'fUseSlideRangeX to fShowSpeakerNote',
                1,
                [
                    flag(0, 'Some slides', 'fUseSlideRangeX', 'Only the slides above are published.'),
                    flag(1, 'A custom show', 'fUseNamedShowX', 'Only a custom show’s slides are published.'),
                    flag(2, 'Opened afterward', 'fLoadInBrowserX', 'The page is opened once it’s made.'),
                    flag(3, 'With notes', 'fShowSpeakerNote', 'The page has the speaker’s notes.'),
                ],
                'What’s in the page.'
            );
            r.u16('Unused', 'unused', { note: UNUSED });
        },
    ],
    0x177d: ['HTMLPublishInfo9Container', 'Web page', 'A web page made from the presentation: where it is, and what’s in it.'],
    0x177e: ['BroadcastDocInfo9Container', 'Broadcast', 'A broadcast of the show over a network.'],
    0x177f: [
        'BroadcastDocInfoAtom',
        'Broadcast’s settings',
        'What’s sent, and when.',
        (r) => {
            r.bits(
                'Settings',
                'fSendAudio to fRecordOnly',
                2,
                [
                    flag(0, 'Sound', 'fSendAudio', 'Sound is sent.'),
                    flag(1, 'Video', 'fSendVideo', 'A picture of the speaker is sent.'),
                    flag(2, 'Camera elsewhere', 'fCameraRemote', 'The camera is on another computer.'),
                    flag(3, 'By NetShow', 'fUseNetShow', 'A NetShow server sends it on.'),
                    flag(4, 'By another server', 'fUseOtherServer', 'Another company’s server sends it on.'),
                    flag(5, 'Email', 'fCanEmail', 'The audience has an address to write to.'),
                    flag(6, 'Chat', 'fCanChat', 'The audience can chat.'),
                    flag(7, 'Recorded', 'fDoArchive', 'The broadcast is kept.'),
                    flag(8, 'Notes', 'fSpeakerNotes', 'The audience sees the speaker’s notes.'),
                    flag(9, 'In a window', 'fQuarterScreen', 'The speaker sees the show in a window.'),
                    flag(10, 'Speaker’s notes', 'fShowTools', 'The speaker sees the notes.'),
                    flag(11, 'Recorded only', 'fRecordOnly', 'It isn’t sent, only recorded.'),
                ],
                'What’s sent, and to whom.'
            );
            const from = dateTime(r, 'Starts', 'startTime', 'When it’s planned to start.');
            dateTime(r, 'Ends', 'endTime', 'When it’s planned to end.');
            return from;
        },
    ],
    0x1784: [
        'EnvelopeFlags9Atom',
        'Email settings',
        'Whether the file was being sent as an email.',
        (r) =>
            void r.bits(
                'Settings',
                'fHasEnvelope to fEnvelopeDirty',
                4,
                [
                    flag(0, 'Has an email', 'fHasEnvelope', 'The email’s data is in the file.'),
                    flag(1, 'Shown', 'fEnvelopeVisible', 'Its address lines are shown.'),
                    flag(4, 'Changed', 'fEnvelopeDirty', 'It was changed since it was last sent.'),
                ],
                'Whether there’s an email.'
            ),
    ],
    0x1785: [
        'EnvelopeData9Atom',
        'Email',
        'The email the file was being sent as.',
        (r, _d, c) => void r.bytes('Data', 'data', c.end - r.at, 'The email’s addresses and subject, as Office keeps them ([MS-OSHARED] 2.3.8.1).'),
    ],
    0x2b0b: ['RoundTripAnimationAtom', 'Animations for PowerPoint 2007', 'The page’s animations as a .pptx has them.', packaged('data', 'The animations')],
    0x2b0d: [
        'RoundTripAnimationHashAtom',
        'Animations’ check for PowerPoint 2007',
        'Tells whether an older version of PowerPoint changed the animations.',
        (r) => void r.u32('Check', 'animationChecksum', { note: 'A number made from the animations.', hex: true }),
    ],
    0x2ee0: ['Comment10Container', 'Comment', 'A comment on the slide: who wrote it, what it says, and where it is.'],
    0x2ee1: [
        'Comment10Atom',
        'Comment’s place',
        'When it was written, and where it is on the slide.',
        (r) => {
            r.i32('Number', 'index', { note: 'Its number among the author’s comments.' });
            const when = dateTime(r, 'Written', 'datetime', 'When it was written.');
            point(r, 'Place', 'anchor', 'Where its mark is on the slide.');
            return when;
        },
    ],
    0x2ee4: ['CommentIndex10Container', 'Commenter', 'Someone who wrote comments.'],
    0x2ee5: [
        'CommentIndex10Atom',
        'Commenter’s color',
        'The color of their comments, and how many they wrote.',
        (r) => {
            r.i32('Color', 'colorIndex', { note: 'Which of PowerPoint’s colors for comments, counting from 0.' });
            r.i32('Highest number', 'commentIndexSeed', { note: 'No comment of theirs has a higher number.' });
        },
    ],
    0x2ee6: [
        'LinkedShape10Atom',
        'Same shape',
        'Which shape of the reviewed copy a shape here is.',
        (r) => {
            r.u32('Shape here', 'shapeIdRef', { note: 'The shape’s number.' });
            r.u32('Shape there', 'linkedShapeIdRef', { note: 'Its number in the other copy.' });
        },
    ],
    0x2ee7: [
        'LinkedSlide10Atom',
        'Same slide',
        'Which slide of the reviewed copy this is.',
        (r) => {
            r.u32('Slide there', 'linkedSlideIdRef', { note: 'The slide’s ID in the other copy.' });
            r.i32('Shapes', 'cLinkedShapes', { note: 'How many shapes are matched after.' });
        },
    ],
    0x2eea: [
        'SlideFlags10Atom',
        'Slide’s settings (2002)',
        'What PowerPoint 2002 added to the slide’s settings.',
        (r) =>
            void r.bits(
                'Settings',
                'fPreserveMaster, fOverrideMasterAnimation',
                4,
                [
                    flag(0, 'Master is kept', 'fPreserveMaster', 'The master stays even when no slide follows it.'),
                    flag(1, 'Own animations', 'fOverrideMasterAnimation', 'It doesn’t follow its master’s animations.'),
                ],
                'More about the slide.'
            ),
    ],
    0x2eeb: ['SlideTime10Atom', 'Slide made', 'When the slide was made, to tell it from others when copies are compared.', (r) => madeAt(r, 'fileTime')],
    0x2eec: ['DiffTree10Container', 'Reviewer’s changes', 'What a reviewer changed, and what of it is shown.'],
    0x2eed: ['DiffContainer', 'Change', 'One thing a reviewer changed, and the changes in it.'],
    0x2eee: [
        'DiffRecordHeaders',
        'What was changed',
        'What kind of thing was changed, and which changes aren’t shown.',
        (r, _d, c) => {
            const kind = u32(r.data, r.at + 4);
            r.yes('Index', 'fIndex', 1, 'What it means depends on the kind of change.');
            r.bytes('Unused', 'unused1 to unused3', 3, UNUSED);
            r.pick('Kind', 'gmiTag', 4, DIFFERENCES, 'What was changed.');
            r.u32('Unused', 'unused4', { note: UNUSED });
            if (r.at + 4 <= c.end) r.bits('Not shown', 'reserved', 4, DIFF_PARTS[kind] ?? [], 'Which of the changes aren’t shown.');
            return DIFFERENCES[kind] ?? 'Unknown';
        },
    ],
    0x2eef: ['SlideListTableSize10Atom', 'How many slides', 'How many slides are listed after.', one('Slides', 'count', 'How many slides follow.')],
    0x2ef0: [
        'SlideListEntry10Atom',
        'Slide',
        'A slide, and when it was made.',
        (r, deck) => {
            const id = r.u32('Slide', 'slideIdRef', { note: 'The slide, by its ID.', show: deck.slide });
            r.u32('Made, high part', 'dwHighDateTime', { note: 'The high half of a Windows FILETIME.', hex: true });
            r.u32('Made, low part', 'dwLowDateTime', { note: 'The low half.', hex: true });
            return `${deck.slide(id)}, ${fileTime(r.u32At(r.at - 4), r.u32At(r.at - 8)) ?? 'no date'}`;
        },
    ],
    0x2ef1: ['SlideListTable10Container', 'When slides were made', 'Each slide, and when it was made: to match slides when copies are compared.'],
    0x2f14: ['CryptSession10Container', 'Encryption', 'How the file is encrypted, and what checks the password. It isn’t encrypted itself.', (r, _d, c) => encryptionHeader(r, c.end)],
    0x32c8: [
        'FontEmbedFlags10Atom',
        'Embedded fonts',
        'How much of its fonts is in the file.',
        (r) =>
            void r.bits(
                'Settings',
                'fSubset, fSubsetOptionConfirmed',
                4,
                [flag(0, 'Only what’s used', 'fSubset', 'Only the characters in use are embedded.'), flag(1, 'Chosen', 'fSubsetOptionConfirmed', 'The author chose so.')],
                'How fonts are embedded.'
            ),
    ],
    0x36b0: [
        'FilterPrivacyFlags10Atom',
        'Privacy',
        'Whether names are left out of the file.',
        (r) => void r.bits('Settings', 'fRemovePII', 4, [flag(0, 'Names removed', 'fRemovePII', 'Personal information is removed when it’s saved.')], 'What’s left out.'),
    ],
    0x36b1: [
        'DocToolbarStates10Atom',
        'Reviewing toolbars',
        'Which toolbars were shown.',
        (r) =>
            void r.bits(
                'Shown',
                'fShowReviewingToolbar, fShowReviewingGallery',
                1,
                [flag(0, 'Reviewing toolbar', 'fShowReviewingToolbar', 'It’s shown.'), flag(1, 'Revisions pane', 'fShowReviewingGallery', 'It’s shown.')],
                'Which toolbars were shown.'
            ),
    ],
    0x36b2: [
        'PhotoAlbumInfo10Atom',
        'Photo album',
        'How the presentation’s photos are laid out.',
        (r) => {
            r.yes('Black and white', 'fUseBlackWhite', 1, 'Whether the photos are shown in shades of gray.');
            r.yes('Captions', 'fHasCaption', 1, 'Whether each photo has a caption under it.');
            const layout = r.pick('Photos', 'layout', 1, ALBUM_LAYOUTS, 'How many are on each slide.');
            r.u8('Unused', 'unused', { note: UNUSED });
            r.pick('Frame', 'frameShape', 2, ALBUM_FRAMES, 'The shape of the frame around each photo.');
            return ALBUM_LAYOUTS[layout];
        },
    ],
    0x36b3: [
        'SmartTagStore11Container',
        'Smart tags',
        'Words Office recognized in the text, and what they are.',
        (r, _d, c) => {
            const count = r.u32('Smart tags', 'cBags', { note: 'How many there are.' });
            r.bytes('Tags', 'propBagStore, rgPpropBag', c.end - r.at, 'The kinds of tag, then each tag’s properties, as Office keeps them ([MS-OSHARED] 2.3.4).');
            return plural(count, 'smart tag');
        },
    ],
    0x3714: ['RoundTripSlideSyncInfo12Container', 'Slide library', 'Where the slide came from, when it’s from a slide library on a server.'],
    0x3715: [
        'SlideSyncInfoAtom12',
        'Slide library’s dates',
        'When the slide was changed there, and put in here.',
        (r) => {
            const when = dateTime(r, 'Changed there', 'dateTimeModified', 'When the slide was last changed on the server.');
            dateTime(r, 'Put in here', 'dateTimeInserted', 'When it was put in this presentation.');
            return when;
        },
    ],
};

function madeAt(r: FieldReader, term: string): string {
    const says = fileTime(r.u32At(r.at), r.u32At(r.at + 4)) ?? 'None';
    r.push({ name: 'Made', offset: r.at, length: 8, value: says, note: 'A Windows FILETIME: 100-nanosecond intervals since 1601, UTC.', term });
    r.at += 8;
    return says;
}

function recoloring(r: FieldReader, deck: Deck, c: Scope): string {
    const flags = r.bits(
        'Settings',
        'fShouldRecolor to fMonoRecolor',
        2,
        [
            flag(0, 'In use', 'fShouldRecolor', 'The colors are swapped.'),
            flag(1, 'Colors left out', 'fMissingColors', 'The picture has more than 64 colors; the others aren’t listed.'),
            flag(2, 'Fills left out', 'fMissingFills', 'The picture has more than 64 fills; the others aren’t listed.'),
            flag(4, 'To one color', 'fMonoRecolor', 'All become the one color below.'),
        ],
        'Whether colors are swapped, and which are listed.'
    );
    const colors = r.u16('Colors', 'cColors', { note: 'How many colors are listed.' });
    const fills = r.u16('Fills', 'cFills', { note: 'How many fills are listed.' });
    wideColor(r, 'One color', 'monoColor', 'The color for all, when they all become one.');
    for (let i = 1; i <= colors + fills && r.at + 44 <= c.end && deck.budget.open; i++) {
        const f = r.group(
            `Swap ${n(i)}`,
            'RecolorEntry',
            () => {
                const on = r.bits('Settings', 'fDoRecolor', 2, [flag(0, 'In use', 'fDoRecolor', 'This one is swapped.')], 'Whether this one is swapped.');
                const to = wideColor(r, 'New color', 'toColor', 'The color it becomes, when the next number doesn’t name one.');
                const index = r.u8('New color’s number', 'toIndex', {
                    note: 'One of the 8 colors of the slide’s scheme, or 8 and up for the color above.',
                    show: (v) => SCHEME_COLORS[v] ?? 'The one above',
                });
                r.u8('Unused', 'unused', { note: UNUSED });
                const kind = r.pick('Kind', 'type', 2, { 0: 'Color', 1: 'Fill' }, 'What’s swapped.');
                let from: string;
                if (kind === 1) {
                    r.u16('Brush', 'lbStyle', { note: 'What kind of fill, as Windows numbers brushes.' });
                    from = wideColor(r, 'Brush’s color', 'lbColor', 'The fill’s color.');
                    r.u16('Hatching', 'lbHatch', { note: 'Which lines the fill is made of, when it’s hatched.' });
                    wideColor(r, 'Foreground', 'fgColor', 'A pattern’s color.');
                    wideColor(r, 'Background', 'bgColor', 'The color behind a pattern.');
                    r.u16('Pattern’s kind', 'bitmapType', { note: 'What kind of bitmap the pattern is.' });
                    r.bytes('Pattern', 'pattern', 8, 'The pattern: 8 rows of 8 pixels.');
                } else {
                    from = wideColor(r, 'Old color', 'fromColor', 'The color that’s swapped.');
                    r.bytes('Unused', 'unused', 26, UNUSED);
                }
                return `${from} to ${index < 8 ? SCHEME_COLORS[index].toLowerCase() : to}${on ? '' : ', not used'}`;
            },
            'One color or fill, and what it becomes.'
        );
        if (f) deck.budget.take(f);
    }
    if (c.end - r.at > 0) r.bytes('Unused', 'unused3', c.end - r.at, UNUSED);
    return flags & 1 ? plural(colors + fills, 'color') : 'Not used';
}
/** Whether a record of this kind can be at the top of the stream: what the directory of objects lists, and the saves. */
export const TOP = new Set([0x03e8, 0x03ee, 0x03f0, 0x03f8, 0x0fc9, 0x1011, 0x1772, 0x0ff5, 0x2f14]);

/** The tags whose data is more records: PowerPoint's own. */
const OWN_TAG = /^___PPT(9|1[0-2])$/;

/** Reads the records from the reader's place to `to`, each a field. Returns how many there were. */
export function readRecords(r: FieldReader, to: number, deck: Deck): number {
    let count = 0;
    while (r.at + 8 <= to) {
        if (!deck.budget.open) {
            r.push(notBrokenDown(r.at, to - r.at, bytesLabel(to - r.at)));
            r.at = to;
            return count;
        }
        readRecord(r, to, deck);
        count++;
    }
    if (r.at < to) r.bytes('Left over', undefined, to - r.at, 'Too short to be a record.');
    return count;
}

/** The 8 bytes every record starts with. */
export function recordHeader(r: FieldReader): void {
    r.bits(
        'Version and instance',
        'rh.recVer, rh.recInstance',
        2,
        [
            [0, 4, 'Version', 'recVer', '15 for a record that holds other records; otherwise, its layout’s version.'],
            [4, 12, 'Instance', 'recInstance', 'What this one is, among others of its kind: that depends on the kind.'],
        ],
        'Two numbers in one: how the record is laid out, and something about it that depends on its kind.',
        (v) => `${v & 15}, ${n(v >>> 4)}`
    );
    r.u16('Record type', 'rh.recType', { note: 'What the record is.', hex: true });
    r.u32('Size', 'rh.recLen', { note: 'How many bytes of the record follow these 8.', show: bytesLabel });
}

/** Reads one record as a field: its header, then what it holds. */
export function readRecord(r: FieldReader, to: number, deck: Deck, named: { name?: string; note?: string } = {}): Field {
    const rec = recordAt(r.data, r.at, to)!;
    const kind = RECORDS[rec.type];
    let [term, name]: [string | undefined, string] = kind ? [kind[0], kind[1]] : [undefined, `Record ${h(rec.type, 4)}`];
    const end = rec.to;
    // PowerPoint marks some records that hold others as if they didn't: the data of its tags.
    const container = rec.version === 15 || (rec.type === 0x138b && OWN_TAG.test(deck.tag));
    const deep = deck.path.length < DEEPEST;
    let counted = 1;
    const f = r.group(name, term, () => {
        recordHeader(r);
        counted += 5;
        const body = r.at;
        const scope: Scope = { instance: rec.instance, container, end, rename: (a, b = term) => ([name, term] = [a, b]) };
        let says = kind?.[3]?.(r, deck, scope) || undefined;
        if (r.at === body && r.at < end) {
            if (rec.type === 0x040b || rec.type === 0x040c) {
                for (const x of readOfficeArt(r.data, r.at, end, deck.budget, 0, deck.art, deck.delayed, artClient(deck))) r.push(x);
                r.at = end;
            } else if (container && deep) {
                deck.path.push(rec.type);
                const count = readRecords(r, end, deck);
                deck.path.pop();
                says ??= plural(count, 'record');
            } else if (rec.type === 0x138b) r.bytes('Data', 'data', end - r.at, 'What the program that made the tag kept in it.');
        }
        if (r.at > end) {
            // Its values say it's longer than it is.
            r.fields = clip(r.fields, end);
            r.at = end;
            deck.short.add(term ?? name);
        }
        if (r.at < end) r.bytes(kind ? 'The rest' : 'Contents', undefined, end - r.at, kind ? 'More of the record than the specification has.' : 'A record the specification doesn’t have.');
        return says;
    })!;
    f.name = named.name ?? name;
    f.term = term;
    f.note = named.note ?? kind?.[2] ?? 'A record the specification doesn’t have.';
    // What's inside a container was counted as it was read.
    deck.budget.left -= counted;
    if (!container && kind) deck.budget.take(...(f.children ?? []).slice(3).filter((x) => !x.term?.startsWith('OfficeArt')));
    return f;
}

/** Fields up to `end`: those past it left out, and one across it cut. */
function clip(fields: Field[], end: number): Field[] {
    return fields.filter((f) => f.offset < end).map((f) => (f.offset + f.length <= end ? f : { ...f, length: end - f.offset, value: 'Cut short', children: f.children && clip(f.children, end) }));
}

/** What PowerPoint keeps in a shape: its place, its text and what it does, as records like the others. */
const artClient =
    (deck: Deck): ArtClient =>
    (r, type, end) => {
        if (type === 0xf010) {
            const size = end - r.at;
            if (size !== 8 && size !== 16) return undefined;
            const [top, left, right, bottom] = (['Top', 'Left', 'Right', 'Bottom'] as const).map((name) =>
                (size === 8 ? r.i16 : r.i32).call(r, name, name.toLowerCase(), { note: 'In 576ths of an inch, from the slide’s top left corner.', show: inches })
            );
            return `${inches(left)}, ${inches(top)} to ${inches(right)}, ${inches(bottom)}`;
        }
        deck.path.push(type);
        deck.textLength = 0;
        const text = r.at;
        readRecords(r, end, deck);
        deck.path.pop();
        if (type === 0xf011) return undefined;
        // The text itself, to find a shape by.
        for (let at = text; ;) {
            const x = recordAt(r.data, at, end);
            if (!x) return undefined;
            if (x.type === 0x0fa0) return quoted(glimpse(new TextDecoder('utf-16le').decode(r.data.subarray(x.from, x.to))));
            if (x.type === 0x0fa8) return quoted(glimpse(narrowText(r.data.subarray(x.from, x.to))));
            at = x.to;
        }
    };
