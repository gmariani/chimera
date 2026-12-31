import { FORMATS } from '../formats';
import { SCORECARDS, type Depth, type Scorecard } from '../formats/scorecards';

/**
 * The formats .chimera reads, as a person would look for them. The registry goes by what a file is made of, so
 * Word's, Excel's and PowerPoint's files are there under the containers they come in (a compound file until 2003, a
 * ZIP since 2007). Here each is listed as what it is, next to the others, and the containers keep the rest.
 */
export interface ListedFormat {
    name: string;
    extensions: string[];
    card?: Scorecard;
}

export const DEPTH_ORDER: Depth[] = ['thorough', 'solid', 'partial', 'early'];

/** What Office's files are listed as, taken out of their containers' extensions. All start alike, so they sort together. */
export const OFFICE: Required<ListedFormat>[] = [
    {
        name: 'Office: Word document',
        extensions: ['doc', 'docx', 'docm', 'dot', 'dotx', 'dotm'],
        card: {
            depth: 'solid',
            checked: 'reference',
            reads: 'Word 6.0 to today’s documents: the text, and since 2007 its styles, lists, tables, pictures, charts, notes, comments, tracked changes and hidden text; macros’ source; embedded objects; what it gets from outside the file; documents locked with a password, opened with it',
            missing: 'formatting isn’t shown with the text of documents from before 2007; pages aren’t laid out',
            against: 'LibreOffice, on 1,691 documents since 2007; catdoc and LibreOffice, on older ones',
        },
    },
    {
        name: 'Office: Excel workbook',
        extensions: ['xls', 'xlsx', 'xlsm', 'xlsb', 'xlt', 'xltx', 'xltm', 'xlam'],
        card: {
            depth: 'solid',
            checked: 'reference',
            reads: 'Excel 5.0 to today’s workbooks: every sheet, hidden ones too, with its cells, formulas and names; since 2007, charts, pictures, comments and connections; macros’ source; workbooks locked with a password, opened with it',
            missing: 'surface and map charts aren’t drawn, and 3-D ones are drawn flat',
            against: 'LibreOffice, on about 1,000 sheets since 2007 and 78,000 formulas in older ones; xlrd',
        },
    },
    {
        name: 'Office: PowerPoint presentation',
        extensions: ['ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'ppsm', 'pot', 'potx', 'potm', 'ppam'],
        card: {
            depth: 'solid',
            checked: 'reference',
            reads: 'PowerPoint 97 to today’s presentations: the slides’ text, pictures and sounds; since 2007, the slides drawn, with their charts, the speaker’s notes, comments, links and what a click does; macros’ source; presentations locked with a password, opened with it',
            missing: 'slides from before 2007 aren’t drawn; animations, 3-D and shadows aren’t shown',
            against: 'LibreOffice, on about 640 presentations since 2007, and Apache POI’s older ones',
        },
    },
    {
        name: 'Office: Outlook message',
        extensions: ['msg'],
        card: {
            depth: 'solid',
            checked: 'reference',
            reads: 'who it’s from and to, its text, its attachments, and every property',
            against: 'plugin_msg and compressed_rtf, on ten messages and templates',
        },
    },
];

/** The containers, by what's left in them. */
const RENAMED: Record<string, string> = {
    cfb: 'Compound file (OLE: Windows Installer, Visio, Publisher)',
    zip: 'ZIP archive (and JAR, EPUB, APK, OpenDocument)',
};

/** Each format once, by name, with the shallowest scorecard when several readers share one. What's only ever a part of another file is left out. */
export function listFormats(): ListedFormat[] {
    const office = new Set(OFFICE.flatMap((o) => o.extensions));
    const byName = new Map<string, { extensions: Set<string>; card?: Scorecard }>();
    for (const f of FORMATS) {
        if (f.partOf) continue;
        const container = RENAMED[f.id];
        const name = container ?? f.name;
        const entry = byName.get(name) ?? { extensions: new Set<string>() };
        for (const e of f.extensions) if (!container || !office.has(e)) entry.extensions.add(e);
        const card = SCORECARDS[f.id];
        if (card && (!entry.card || DEPTH_ORDER.indexOf(card.depth) > DEPTH_ORDER.indexOf(entry.card.depth))) entry.card = card;
        byName.set(name, entry);
    }
    return [...[...byName].map(([name, e]) => ({ name, extensions: [...e.extensions], card: e.card })), ...OFFICE].sort((a, b) => a.name.localeCompare(b.name));
}
