import { bytesLabel } from '../../core/bytes';
import { n } from '../../core/field-reader';
import type { Entry, ParseContext, Preview, TableRow } from '../../core/types';
import cfb from '../cfb';
import { readExcel } from './excel';
import { BinaryPackage, isBinaryPart } from './excel-binary';
import { Package, properties, type Relationship } from './package';
import { readPowerPoint } from './powerpoint';
import { readWord } from './word';

/**
 * Office's files since 2007 (.docx, .xlsx, .pptx, and the ones with macros), and what else is packaged as they are
 * (NuGet's packages, Visual Studio's extensions, 3MF models): what kind it is, what it says about itself, how its parts
 * are connected, and what it would reach for outside itself. The ZIP they're in is read by zip.ts.
 *
 * What a file is comes from the type of its main part, which the package's own relationships lead to; its name
 * doesn't matter to a program that's handed it, and is checked against that.
 */

export interface OfficeView {
    title: string;
    kind: string;
    summary: [string, string][];
    items: { title: string; preview: Preview }[];
    /** What its macros say, taken out: listed first. */
    entries: Entry[];
    /** What each file in it is for, by its name in the ZIP. */
    notes: Map<string, string>;
    /** The files that are parts of an Excel binary workbook: records, not XML. */
    binary: Set<string>;
    warnings: string[];
    alerts: string[];
}

interface Kind {
    title: string;
    ext: string;
    program: string;
}
const kinds = (program: string, base: string, list: [type: string, title: string, ext: string][]) => list.map(([type, title, ext]): [string, Kind] => [base + type, { title, ext, program }]);
/** What a file is, by its main part's type (without its "+xml"). */
const KINDS = new Map<string, Kind>([
    ...kinds('Word', 'application/vnd.openxmlformats-officedocument.wordprocessingml.', [
        ['document.main', 'Word document', 'docx'],
        ['template.main', 'Word template', 'dotx'],
    ]),
    ...kinds('Word', 'application/vnd.ms-word.', [
        ['document.macroenabled.main', 'Word document with macros', 'docm'],
        ['template.macroenabledtemplate.main', 'Word template with macros', 'dotm'],
    ]),
    ...kinds('Excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.', [
        ['sheet.main', 'Excel workbook', 'xlsx'],
        ['template.main', 'Excel template', 'xltx'],
    ]),
    ...kinds('Excel', 'application/vnd.ms-excel.', [
        ['sheet.macroenabled.main', 'Excel workbook with macros', 'xlsm'],
        ['template.macroenabled.main', 'Excel template with macros', 'xltm'],
        ['addin.macroenabled.main', 'Excel add-in', 'xlam'],
        ['sheet.binary.macroenabled.main', 'Excel binary workbook', 'xlsb'],
    ]),
    ...kinds('PowerPoint', 'application/vnd.openxmlformats-officedocument.presentationml.', [
        ['presentation.main', 'PowerPoint presentation', 'pptx'],
        ['slideshow.main', 'PowerPoint slide show', 'ppsx'],
        ['template.main', 'PowerPoint template', 'potx'],
    ]),
    ...kinds('PowerPoint', 'application/vnd.ms-powerpoint.', [
        ['presentation.macroenabled.main', 'PowerPoint presentation with macros', 'pptm'],
        ['slideshow.macroenabled.main', 'PowerPoint slide show with macros', 'ppsm'],
        ['template.macroenabled.main', 'PowerPoint template with macros', 'potm'],
        ['addin.macroenabled.main', 'PowerPoint add-in', 'ppam'],
    ]),
    ...kinds('Visio', 'application/vnd.ms-visio.', [
        ['drawing.main', 'Visio drawing', 'vsdx'],
        ['drawing.macroenabled.main', 'Visio drawing with macros', 'vsdm'],
        ['stencil.main', 'Visio stencil', 'vssx'],
        ['template.main', 'Visio template', 'vstx'],
    ]),
]);
/** Files macros aren't let into, by extension: Office won't open one of these whose main part says it has them. */
const NO_MACROS = /^(docx|dotx|xlsx|xltx|pptx|ppsx|potx)$/;

/** What a part is for, by the relationship that leads to it: [in the list of connections, about the file]. */
const ROLES: Record<string, string> = {
    officeDocument: 'the main part: everything else is reached from here',
    'core-properties': 'the title, author and dates',
    'extended-properties': 'the program, company and counts',
    extendedProperties: 'the program, company and counts',
    'custom-properties': 'properties added by hand, or by a company’s own tools',
    customProperties: 'properties added by hand, or by a company’s own tools',
    thumbnail: 'a small picture of the first page, for folders to show',
    styles: 'the styles, by name',
    stylesWithEffects: 'the styles, with Word 2010’s text effects',
    settings: 'the document’s settings',
    webSettings: 'settings for saving it as a web page',
    fontTable: 'the fonts it uses, and what to use in their place',
    font: 'a font, scrambled so it isn’t used elsewhere',
    numbering: 'how its lists are numbered',
    footnotes: 'the footnotes',
    endnotes: 'the endnotes',
    comments: 'the comments',
    commentsExtended: 'which comments answer which, and which are settled',
    commentsIds: 'numbers that stay with the comments',
    commentsExtensible: 'more about the comments',
    people: 'who wrote the comments',
    person: 'who wrote the comments',
    threadedComment: 'comments and their answers',
    sheetMetadata: 'more about some cells’ values: arrays that spill, pictures in cells',
    header: 'a header',
    footer: 'a footer',
    theme: 'the theme: its colors and fonts',
    themeOverride: 'colors and fonts used in place of the theme’s',
    image: 'a picture',
    hdphoto: 'a picture, with more colors than most',
    hyperlink: 'where a link leads',
    chart: 'a chart',
    chartEx: 'a chart of the newer kinds',
    chartUserShapes: 'shapes drawn on a chart',
    chartStyle: 'a chart’s style',
    chartColorStyle: 'a chart’s colors',
    diagramData: 'a SmartArt diagram: what it says',
    diagramLayout: 'a SmartArt diagram: how it’s laid out',
    diagramQuickStyle: 'a SmartArt diagram: its style',
    diagramColors: 'a SmartArt diagram: its colors',
    diagramDrawing: 'a SmartArt diagram, as it was last drawn',
    oleObject: 'an embedded object, for another program to open',
    package: 'an embedded Office file',
    control: 'an ActiveX control',
    activeXControlBinary: 'an ActiveX control’s data',
    ctrlProp: 'a form control’s settings',
    vbaProject: 'the macros',
    wordVbaData: 'which macros answer Word’s events',
    keyMapCustomizations: 'changed shortcut keys and toolbars',
    attachedToolbars: 'toolbars it brings along',
    extensibility: 'buttons it adds to the ribbon',
    ui: 'buttons it adds to the ribbon',
    customXml: 'data kept with the document, that its text can show',
    customXmlProps: 'what the data beside it is',
    attachedTemplate: 'the template it’s based on',
    mailMergeSource: 'where a mail merge gets its data',
    mailMergeHeaderSource: 'where a mail merge gets its column names',
    glossaryDocument: 'building blocks: text ready to insert',
    aFChunk: 'another document, merged in when this one opens',
    subDocument: 'another document this one shows as a part of itself',
    frame: 'a web page shown in a frame',
    printerSettings: 'settings for the printer',
    origin: 'the start of its digital signatures',
    signature: 'a digital signature',
    certificate: 'a signer’s certificate',
    worksheet: 'a sheet',
    chartsheet: 'a sheet that’s one chart',
    dialogsheet: 'a dialog box, from Excel 5.0',
    xlMacrosheet: 'a sheet of Excel 4.0 macros',
    xlIntlMacrosheet: 'a sheet of Excel 4.0 macros',
    sharedStrings: 'the text its cells use, each once',
    calcChain: 'the order its formulas are worked out in',
    drawing: 'the pictures, charts and shapes on a sheet',
    vmlDrawing: 'shapes in Office 2003’s form: comments’ boxes, buttons',
    table: 'a table on a sheet',
    pivotTable: 'a pivot table',
    pivotCacheDefinition: 'the data behind a pivot table',
    pivotCacheRecords: 'the data behind a pivot table, row by row',
    connections: 'where it gets data from',
    queryTable: 'a query that fills cells',
    xlBinaryIndex: 'where a sheet’s rows are, so Excel can go to one without reading the rest',
    externalLink: 'another workbook its formulas use',
    externalLinkPath: 'where the other workbook is',
    externalLinkMissing: 'where the other workbook was',
    slide: 'a slide',
    slideLayout: 'a slide layout',
    slideMaster: 'a master slide',
    notesSlide: 'a slide’s notes',
    notesMaster: 'how notes pages look',
    handoutMaster: 'how handouts look',
    presProps: 'the presentation’s settings',
    viewProps: 'how it was last viewed',
    tableStyles: 'the styles tables can have',
    commentAuthors: 'who wrote the comments',
    authors: 'who wrote the comments',
    tags: 'data an add-in keeps with it',
    audio: 'a sound',
    video: 'a video',
    media: 'a sound or a video',
};

/** An address on another computer: a web server, or a Windows share. */
const REMOTE = /^(?:(?:https?|ftp|mhtml|ms-[\w-]+):|\\\\|\/\/|file:(?:\/\/|\\\\)(?![\\/]*[a-z]:)(?!\/[^\\/])(?!localhost\b))/i;
const MOST_ROWS = 5_000;

/** What reading from outside gives away, said the same way each time. */
const TELLS = 'that tells the server the file was opened, and a \\\\server address sends it the reader’s Windows sign-in';

/** What a document reaches for outside itself, by what it's for. Links a person follows aren't here. */
function reaches(all: { source: string; r: Relationship }[], program: string, warnings: string[], alerts: string[]): [string, string][] {
    const summary: [string, string][] = [];
    const targets = (type: RegExp) => [...new Set(all.filter(({ r }) => r.external && type.test(r.type)).map(({ r }) => r.target))];
    const said = (list: string[]) =>
        `${list
            .slice(0, 3)
            .map((t) => (t.length > 300 ? `${t.slice(0, 300)}…` : t))
            .join(', ')}${list.length > 3 ? `, and ${n(list.length - 3)} more` : ''}`;
    const templates = targets(/^attachedTemplate$/);
    if (templates.length) summary.push(['Template', said(templates)]);
    const away = templates.filter((t) => REMOTE.test(t));
    if (away.length)
        alerts.push(`Its template is on another computer (${said(away)}), and ${program} fetches it when the document opens: a way to bring in macros that aren’t in the file (template injection).`);

    const objects = targets(/^(oleObject|package)$/);
    const far = objects.filter((t) => REMOTE.test(t));
    if (far.length)
        alerts.push(
            `An object in it is kept on another computer (${said(far)}), and ${program} fetches it when it’s shown or updated.${
                far.some((t) => /^mhtml:|!/i.test(t))
                    ? ' An address like that, ending in “!” or starting with “mhtml:”, is how documents made Windows run a web page’s code (CVE-2021-40444, CVE-2022-30190).'
                    : ' Documents have used such links to run code from a web server (CVE-2017-0199).'
            }`
        );
    const linked = objects.filter((t) => !REMOTE.test(t));
    if (linked.length) summary.push(['Linked to', said(linked)]);

    for (const [type, what] of [
        [/^frame$/, 'A page shown in a frame'],
        [/^(aFChunk|subDocument)$/, 'Another document it takes in'],
        [/^(mailMergeSource|mailMergeHeaderSource)$/, 'Its mail merge’s data'],
        [/^image$/, 'A picture in it'],
        [/^(audio|video|media)$/, 'A sound or video in it'],
        [/^externalLinkPath$/, 'Another workbook its formulas use'],
    ] as const) {
        const list = targets(type).filter((t) => REMOTE.test(t));
        if (list.length) warnings.push(`${what} is on another computer (${said(list)}): when ${program} fetches it, ${TELLS}.`);
    }
    return summary;
}

/** The macros, by the reader for the compound file they're in. */
function macros(pkg: Package, entries: readonly Entry[], sources: { source: string; r: Relationship }[], context: ParseContext): Pick<OfficeView, 'entries' | 'items' | 'summary' | 'warnings'> {
    const out: ReturnType<typeof macros> = { entries: [], items: [], summary: [], warnings: [] };
    // Found by what they're for, not by name: a project can be called anything.
    const parts = new Set(sources.flatMap(({ r }) => (r.type === 'vbaProject' && r.part ? [r.part.name] : [])));
    for (const f of pkg.files) if (/vbaProject$/i.test(pkg.typeOf(f.name))) parts.add(f.name);
    for (const name of parts) {
        const entry = entries.find((e) => e.name === name);
        if (!entry) continue;
        try {
            const project = cfb.parse(entry.data, { ...context, name: 'vbaProject.bin' }, { project: true });
            out.warnings.push(...project.warnings);
            out.summary.push(...project.summary.filter(([key]) => key === 'Macros'));
            for (const x of project.entries ?? []) if (/\.(bas|cls)$/.test(x.label)) out.entries.push({ ...x, name: `Macros/${x.name}`, label: `Macros/${x.label}`, offset: entry.offset });
            if (project.preview?.kind === 'stack') out.items.push(...project.preview.items.filter((x) => x.title.startsWith('Macros')));
        } catch (e) {
            out.warnings.push(`It has macros (${name}), but they can’t be read: ${e instanceof Error ? e.message : e}`);
        }
        // The first is the one a program runs; more is odd enough to say.
        if (parts.size > 1) out.warnings.push(`It has ${n(parts.size)} macro projects, where a file has one: ${[...parts].slice(0, 5).join(', ')}.`);
        break;
    }
    return out;
}

/** What a package that isn't Office's is, by the files such a thing always has. */
function otherKind(pkg: Package): string {
    const names = pkg.files.map((f) => f.name.toLowerCase());
    if (names.some((x) => /^[^/]+\.nuspec$/.test(x))) return 'NuGet package (.nupkg)';
    if (names.includes('extension.vsixmanifest')) return 'Visual Studio extension (.vsix)';
    if (names.includes('appxmanifest.xml') || names.includes('appxmetadata/appxbundlemanifest.xml')) return 'Windows app package (.appx, .msix)';
    if (pkg.relationships('').some((r) => r.type === '3dmodel')) return '3D model (.3mf)';
    if (pkg.relationships('').some((r) => r.type === 'fixedrepresentation')) return 'XPS document (.xps, .oxps)';
    return 'Package (Open Packaging Conventions, as Office’s files are)';
}

export function readOffice(entries: readonly Entry[], context: ParseContext): OfficeView {
    const files = entries.flatMap((e) => (e.name === null ? [] : [{ name: e.name, data: e.data }]));
    // The binary kind's parts say what an .xlsx file's do, only not in XML.
    const pkg = files.some((f) => /\.bin$/i.test(f.name)) ? new BinaryPackage(files) : new Package(files);
    const main = pkg.relationships('').find((r) => r.type === 'officeDocument');
    const type = main?.part
        ? pkg
              .typeOf(main.part.name)
              .toLowerCase()
              .replace(/\+xml$/, '')
        : '';
    // Strict files have the same types; an unknown one is told by where its main part's kind of thing is kept.
    const kind = KINDS.get(type);
    const view: OfficeView = {
        title: kind ? `${kind.title} (.${kind.ext})` : 'ZIP archive',
        kind: '',
        summary: [],
        items: [],
        entries: [],
        notes: new Map(),
        binary: new Set(),
        warnings: [],
        alerts: [],
    };
    if (!kind) {
        if (!main) {
            view.kind = otherKind(pkg);
            return view;
        }
        view.kind = 'Office document (Office Open XML)';
        if (!main.part) view.warnings.push(`Its main part, ${main.target}, isn’t in it: Office wouldn’t open it.`);
        else if (type) view.warnings.push(`Its main part, ${main.part.name}, is of a type not known here (${type}).`);
        else view.warnings.push(`It doesn’t say what type its main part, ${main.part.name}, is: Office wouldn’t open it.`);
    } else view.kind = `${kind.program} file, in Office Open XML`;
    const program = kind?.program ?? 'Office';

    const all = pkg.sources.flatMap((source) => pkg.relationships(source).map((r) => ({ source, r })));
    for (const { r } of all) if (r.part && ROLES[r.type] && !view.notes.has(r.part.name)) view.notes.set(r.part.name, ROLES[r.type]);
    for (const f of pkg.files) {
        if (f.name.toLowerCase() === '[content_types].xml') view.notes.set(f.name, 'what type each part is');
        else if (/(^|\/)_rels\/[^/]*\.rels$/i.test(f.name))
            view.notes.set(f.name, f.name.toLowerCase() === '_rels/.rels' ? 'where to start: the package’s own connections' : 'what the part it’s named for uses');
        else if (!view.notes.has(f.name) && !f.name.endsWith('/')) view.notes.set(f.name, 'nothing in the package leads to it');
    }

    const about = properties(pkg);
    view.summary.push(...about.summary);
    if (kind?.program === 'Word') {
        const word = readWord(pkg, main!.part!.name, about.summary.find(([key]) => key === 'Title')?.[1].slice(0, 200));
        view.summary.push(...word.summary);
        view.items.push(...word.items);
        view.warnings.push(...word.warnings);
        view.alerts.push(...word.alerts);
    }
    if (kind?.program === 'Excel') {
        // Printers' settings and macros are .bin files too, but of other types.
        for (const f of files) if (/\.bin$/i.test(f.name) && /^application\/vnd\.ms-excel\.(?!attachedtoolbars)/i.test(pkg.typeOf(f.name)) && isBinaryPart(f.data)) view.binary.add(f.name);
        const excel = readExcel(pkg, main!.part!.name);
        view.summary.push(...excel.summary);
        view.items.push(...excel.items);
        view.warnings.push(...excel.warnings);
        view.alerts.push(...excel.alerts);
    }
    if (kind?.program === 'PowerPoint') {
        const deck = readPowerPoint(pkg, main!.part!.name);
        view.summary.push(...deck.summary);
        view.items.push(...deck.items);
        view.warnings.push(...deck.warnings);
        view.alerts.push(...deck.alerts);
    }
    view.summary.push(...reaches(all, program, view.warnings, view.alerts));

    const vba = macros(pkg, entries, all, context);
    view.summary.push(...vba.summary);
    view.items.push(...vba.items);
    view.entries.push(...vba.entries);
    view.warnings.push(...vba.warnings);
    const ext = /\.([^./\\]+)$/.exec(context.name ?? '')?.[1].toLowerCase() ?? '';
    if (kind && NO_MACROS.test(ext) && /m$/.test(kind.ext))
        view.warnings.push(
            `It’s named .${ext}, a kind of file that can’t have macros, but inside it says it’s a ${kind.title.replace(/^\w+ /, '')} (.${kind.ext}): ${program} won’t open it by this name, and one renamed like that can be meant to get past a filter.`
        );

    if (all.some(({ r }) => r.type === 'signature')) view.summary.push(['Signed', 'yes; the signature isn’t checked here']);
    const missing = all.filter(({ r }) => !r.external && !r.part && !/^#|^$|^NULL$/i.test(r.target.replace(/^.*\//, '')));
    if (missing.length)
        view.warnings.push(
            `${missing.length === 1 ? 'A part it uses isn’t' : `${n(missing.length)} parts it uses aren’t`} in the file: ${missing
                .slice(0, 3)
                .map(({ r }) => r.target.slice(0, 200))
                .join(', ')}${missing.length > 3 ? '…' : ''}. It’s damaged, or something was taken out.`
        );
    view.warnings.push(...pkg.problems);

    if (about.custom.length)
        view.items.push({
            title: 'Properties added to it',
            preview: {
                kind: 'table',
                columns: [
                    { key: 'name', label: 'Name' },
                    { key: 'value', label: 'Value' },
                ],
                groups: ['Properties'],
                rows: about.custom.map(([name, value]) => ({ group: 'Properties', cells: { name, value } })),
            },
        });
    const rows = all.slice(0, MOST_ROWS).map(({ source, r }): TableRow => ({
        group: r.external ? 'Outside the file' : 'Inside the file',
        cells: { from: source || '(the package)', to: r.target, role: ROLES[r.type] ?? r.type, id: r.id, size: r.part ? bytesLabel(r.part.data.length) : r.external ? '' : 'not in the file' },
    }));
    if (rows.length)
        view.items.push({
            title: 'How its parts connect',
            preview: {
                kind: 'table',
                columns: [
                    { key: 'from', label: 'From' },
                    { key: 'to', label: 'To' },
                    { key: 'role', label: 'What for' },
                    { key: 'size', label: 'Size' },
                    { key: 'id', label: 'ID' },
                ],
                groups: ['Outside the file', 'Inside the file'].filter((g) => rows.some((r) => r.group === g)),
                rows,
            },
        });
    return view;
}
