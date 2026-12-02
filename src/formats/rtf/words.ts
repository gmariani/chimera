/**
 * RTF's control words in words: what each one does, and how to read its number. From Microsoft's "Rich Text Format
 * (RTF) Specification", version 1.9.1, and for Outlook's HTML in RTF, [MS-OXRTFEX].
 *
 * A word's number is read by its kind: twips (a twentieth of a point, 1,440 an inch), half points (font sizes), a font's
 * or a color's number in its table, a language (a Windows LCID), a code page, a flag (no number or anything but 0 is
 * on), or a number as it is.
 */

type Kind = 'plain' | 'flag' | 'twips' | 'half' | 'number' | 'font' | 'color' | 'lang' | 'codepage' | 'none' | 'percent' | 'style' | 'emu' | 'rsid';

interface Word {
    label: string;
    kind: Kind;
    note?: string;
}

const w = (label: string, kind: Kind = 'none', note?: string): Word => ({ label, kind, ...(note ? { note } : {}) });

/** The words read here, by name. */
export const WORDS: Record<string, Word> = {
    // The document.
    rtf: w('RTF version', 'number', 'The first word of every RTF file: the format’s version (1; NeXT’s and Apple’s editors wrote 0).'),
    ansi: w('Character set: ANSI', 'none', 'Text is in a Windows code page; \\ansicpg says which one.'),
    mac: w('Character set: Mac', 'none', 'Text is in the Mac’s Roman character set.'),
    pc: w('Character set: PC', 'none', 'Text is in the IBM PC’s code page 437.'),
    pca: w('Character set: PC (850)', 'none', 'Text is in code page 850.'),
    ansicpg: w('Code page', 'codepage', "The code page for characters written as \\'hh (a byte in hex). A font can set its own code page, and then that one is used."),
    fromhtml: w('Made from HTML', 'none', 'Outlook wrapped an HTML email in RTF ([MS-OXRTFEX]). The \\htmltag groups hold the HTML; text between \\htmlrtf and \\htmlrtf0 is only for RTF readers.'),
    fromtext: w('Made from plain text', 'none', 'Outlook wrapped a plain-text email in RTF.'),
    deff: w('Default font', 'font', 'The font for text that doesn’t choose one.'),
    adeff: w('Default font (other scripts)', 'font'),
    stshfdbch: w('Default East Asian font for styles', 'font'),
    stshfloch: w('Default font for styles (low ANSI)', 'font'),
    stshfhich: w('Default font for styles (high ANSI)', 'font'),
    stshfbi: w('Default font for styles (right to left)', 'font'),
    deflang: w('Default language', 'lang'),
    deflangfe: w('Default East Asian language', 'lang'),
    adeflang: w('Default language (other scripts)', 'lang'),
    uc: w('Stand-in characters after \\u', 'number', 'How many fallback characters follow each \\u, for readers that don’t know Unicode. Readers that do skip them.'),
    deftab: w('Default tab stops, every', 'twips'),
    viewkind: w('How Word shows it', 'number', '0 none, 1 page layout, 2 outline, 3 master document, 4 normal, 5 web layout.'),
    viewscale: w('Zoom', 'percent'),
    viewzk: w('Zoom kind', 'number', 'How the zoom was set: 0 none, 1 full page, 2 best fit.'),
    paperw: w('Paper width', 'twips'),
    paperh: w('Paper height', 'twips'),
    margl: w('Left margin', 'twips'),
    margr: w('Right margin', 'twips'),
    margt: w('Top margin', 'twips'),
    margb: w('Bottom margin', 'twips'),
    gutter: w('Gutter', 'twips', 'Extra room at the binding.'),
    margmirror: w('Mirrored margins', 'flag'),
    landscape: w('Landscape', 'flag'),
    facingp: w('Facing pages', 'flag'),
    widowctrl: w('Widow and orphan control', 'flag', 'No lone first or last line of a paragraph on a page.'),
    ftnbj: w('Footnotes at the bottom of the page', 'flag'),
    aenddoc: w('Endnotes at the end of the document', 'flag'),
    formshade: w('Form fields shaded', 'flag'),
    titlepg: w('First page has its own header and footer', 'flag'),
    noxlattoyen: w('Don’t turn backslashes into yen signs', 'flag'),
    hyphauto: w('Hyphenate by itself', 'flag'),
    hyphhotz: w('Hyphenation zone', 'twips'),
    hyphcaps: w('Hyphenate words in capitals', 'flag'),
    version: w('Version (saves)', 'number', 'How many times the document has been saved.'),
    vern: w('Version of the program that wrote it', 'plain', 'The internal version number of the program that wrote it.'),
    edmins: w('Minutes spent editing', 'number', 'Counted by Word while the document was open.'),
    nofpages: w('Pages', 'number', 'As Word counted them when it saved the document.'),
    nofwords: w('Words', 'number', 'As Word counted them when it saved the document.'),
    nofchars: w('Characters', 'number', 'As Word counted them when it saved the document, spaces left out.'),
    nofcharsws: w('Characters with spaces', 'number', 'As Word counted them when it saved the document.'),
    id: w('Document ID', 'plain', 'A number Word gives the document, for its own use.'),
    yr: w('Year', 'plain', 'Part of a date in the document’s information.'),
    mo: w('Month', 'number', 'Part of a date in the document’s information: 1 is January.'),
    dy: w('Day', 'number', 'Part of a date in the document’s information.'),
    hr: w('Hour', 'number', 'Part of a date in the document’s information, 0 to 23.'),
    min: w('Minute', 'number', 'Part of a date in the document’s information.'),
    sec: w('Second', 'number', 'Part of a date in the document’s information.'),
    // Destinations: groups whose text is something other than the document's.
    fonttbl: w('Font table', 'none', 'Every font the document uses, each with its number, family, character set and name.'),
    colortbl: w('Color table', 'none', 'Every color the document uses. Each is written as its red, green and blue, ending in “;”. The first is often empty, meaning “auto”: the color Word picks.'),
    stylesheet: w('Style sheet', 'none', 'The document’s styles, each with its number, its formatting and its name.'),
    info: w('Document information', 'none', 'Title, author, dates and counts, as Word shows them under File, Properties.'),
    title: w('Title', 'none', 'The document’s title, as Word shows it under File, Properties.'),
    subject: w('Subject', 'none', 'What the document is about, as its author gave it.'),
    author: w('Author', 'none', 'Who wrote the document: the name the program was set up with.'),
    operator: w('Last saved by', 'none', 'Who last saved the document: the name the program was set up with.'),
    company: w('Company', 'none', 'The author’s company, as the program was set up with it.'),
    manager: w('Manager', 'none', 'The author’s manager, as given in the document’s properties.'),
    category: w('Category', 'none', 'A category the author gave the document.'),
    keywords: w('Keywords', 'none', 'Words to find the document by, as its author gave them.'),
    comment: w('Comments', 'none', 'Comments on the document. Word writes them as \\doccomm; \\comment is an older form.'),
    doccomm: w('Comments', 'none', 'Comments on the document, as Word shows them under File, Properties.'),
    hlinkbase: w('Base address for links', 'none', 'Where relative links in the document start from.'),
    creatim: w(
        'Created',
        'none',
        'When the document was created. Its parts follow as control words: \\yr, \\mo, \\dy, \\hr and \\min (and sometimes \\sec), in the time of the computer that saved it. A year of 0 means never.'
    ),
    revtim: w(
        'Last saved',
        'none',
        'When the document was last saved. Its parts follow as control words: \\yr, \\mo, \\dy, \\hr and \\min (and sometimes \\sec), in the time of the computer that saved it. A year of 0 means never.'
    ),
    printim: w(
        'Last printed',
        'none',
        'When the document was last printed. Its parts follow as control words: \\yr, \\mo, \\dy, \\hr and \\min (and sometimes \\sec), in the time of the computer that saved it. A year of 0 means never.'
    ),
    buptim: w(
        'Backed up',
        'none',
        'When the document was last backed up. Its parts follow as control words: \\yr, \\mo, \\dy, \\hr and \\min (and sometimes \\sec), in the time of the computer that saved it. A year of 0 means never.'
    ),
    generator: w('Program that wrote it'),
    template: w('Attached template', 'none', 'The template attached to the document, as a path or a web address. Word fetches it when the document opens.'),
    pict: w('Picture', 'none', 'A picture. Control words give its format, size and scale; then comes its data in hex (or as raw bytes after \\bin).'),
    object: w('Object', 'none', 'An object that another program shows and edits: an equation, a spreadsheet, a file shown as an icon. Its kind, class and data follow, then the picture shown for it.'),
    objdata: w('Object data', 'none', 'The object, in hex: an OLE 1.0 header (class, topic, item), then the program’s own data.'),
    objclass: w('Object class', 'none', 'Which program the object is for.'),
    objname: w('Object name'),
    result: w('What the object shows', 'none', 'The picture shown in the document for the object.'),
    field: w('Field', 'none', 'Text that Word works out, like a page number, a date or a link. Its instruction comes first, then the result it last showed.'),
    fldinst: w('Field instruction', 'none', 'What the field does: a word (HYPERLINK, PAGE, DATE…) and its arguments.'),
    fldrslt: w('Field result', 'none', 'What the field showed when the document was saved.'),
    header: w('Header'),
    headerl: w('Header (left pages)'),
    headerr: w('Header (right pages)'),
    headerf: w('Header (first page)'),
    footer: w('Footer'),
    footerl: w('Footer (left pages)'),
    footerr: w('Footer (right pages)'),
    footerf: w('Footer (first page)'),
    footnote: w('Footnote'),
    annotation: w('Comment'),
    listtable: w('List table', 'none', 'The definitions of the document’s numbered and bulleted lists.'),
    listoverridetable: w('List overrides', 'none', 'The lists as paragraphs use them (\\ls points here), each based on a definition in the list table.'),
    list: w('List'),
    listlevel: w('List level'),
    listtext: w('List number as text', 'none', 'The number or bullet, written out for readers that don’t number lists.'),
    pntext: w('Number as text', 'none', 'The paragraph’s number or bullet, written out for older readers.'),
    pn: w('Paragraph numbering (Word 6)'),
    pnseclvl: w('Section numbering level'),
    themedata: w('Theme', 'none', 'The Office theme (colors, fonts), as a zipped file in hex.'),
    colorschememapping: w('Color scheme', 'none', 'How the theme’s colors are used, as XML in hex.'),
    datastore: w('Data store', 'none', 'XML data attached to the document, in hex.'),
    latentstyles: w('Built-in styles', 'none', 'Word’s built-in styles, and which are shown.'),
    rsidtbl: w('Revision IDs', 'none', 'The IDs Word gives each editing session, so it can merge copies of the document later.'),
    xmlnstbl: w('XML namespaces'),
    shp: w('Shape', 'none', 'A drawing object: a text box, a picture placed on the page, a line.'),
    shpinst: w('Shape’s properties'),
    shptxt: w('Shape’s text'),
    shppict: w('Shape’s picture'),
    nonshppict: w('Picture for older readers', 'none', 'The same picture, for readers that don’t know shapes: Word skips it.'),
    sp: w('Shape property'),
    sn: w('Property name'),
    sv: w('Property value'),
    bkmkstart: w('Bookmark starts'),
    bkmkend: w('Bookmark ends'),
    pgdsctbl: w('Page styles'),
    userprops: w('Own properties'),
    docvar: w('Document variable'),
    ftnsep: w('Footnote separator'),
    mmathPr: w('Equation settings'),
    htmltag: w('HTML', 'none', 'Outlook’s HTML, kept to rebuild the original email ([MS-OXRTFEX]).'),
    mhtmltag: w('HTML (rewritten address)', 'none', 'An address Outlook rewrote; skipped when the HTML is rebuilt.'),
    htmlrtf: w('RTF only', 'flag', 'What follows, up to \\htmlrtf0, is only for RTF readers: it isn’t part of the original HTML.'),
    htmlbase: w('Rewritten address follows'),
    // Fonts.
    f: w('Font', 'font'),
    fnil: w('Family: unknown'),
    froman: w('Family: serif (roman)'),
    fswiss: w('Family: sans serif (swiss)'),
    fmodern: w('Family: monospaced (modern)'),
    fscript: w('Family: script'),
    fdecor: w('Family: decorative'),
    ftech: w('Family: symbols (technical)'),
    fbidi: w('Family: right to left'),
    fcharset: w('Character set', 'number', 'Which code page the font’s text is in: 0 Western, 2 symbols, 128 Japanese, 204 Cyrillic, 238 Central European, and so on.'),
    fprq: w('Pitch', 'number', '0 default, 1 fixed (monospaced), 2 variable.'),
    panose: w('PANOSE classification'),
    falt: w('Name to use if it isn’t there'),
    fontemb: w('Embedded font'),
    // Colors.
    red: w('Red', 'number', 'How much red is in the color, from 0 to 255. The next “;” ends the color.'),
    green: w('Green', 'number', 'How much green is in the color, from 0 to 255. The next “;” ends the color.'),
    blue: w('Blue', 'number', 'How much blue is in the color, from 0 to 255. The next “;” ends the color.'),
    // Character formatting.
    plain: w('Plain text', 'none', 'Resets character formatting to the default.'),
    fs: w('Font size', 'half'),
    afs: w('Font size (other scripts)', 'half'),
    b: w('Bold', 'flag'),
    ab: w('Bold (other scripts)', 'flag'),
    i: w('Italic', 'flag'),
    ai: w('Italic (other scripts)', 'flag'),
    ul: w('Underline', 'flag'),
    uld: w('Dotted underline', 'flag'),
    uldb: w('Double underline', 'flag'),
    ulw: w('Underline words', 'flag'),
    ulnone: w('No underline'),
    ulc: w('Underline color', 'color'),
    strike: w('Strikethrough', 'flag'),
    striked: w('Double strikethrough', 'flag'),
    caps: w('All capitals', 'flag'),
    scaps: w('Small capitals', 'flag'),
    v: w('Hidden', 'flag', 'Hidden text: not shown or printed.'),
    super: w('Superscript', 'flag'),
    sub: w('Subscript', 'flag'),
    nosupersub: w('Neither super- nor subscript'),
    up: w('Raised', 'half'),
    dn: w('Lowered', 'half'),
    cf: w('Text color', 'color'),
    cb: w('Background color', 'color'),
    chcbpat: w('Shading color', 'color'),
    highlight: w('Highlight', 'color'),
    lang: w('Language', 'lang'),
    langfe: w('East Asian language', 'lang'),
    alang: w('Language (other scripts)', 'lang'),
    langnp: w('Language', 'lang'),
    langfenp: w('East Asian language', 'lang'),
    noproof: w('Not spell-checked', 'flag'),
    kerning: w('Kerning above', 'half'),
    expnd: w('Letter spacing (quarter points)', 'number', 'In quarter points: positive spreads the letters, negative squeezes them.'),
    expndtw: w('Letter spacing', 'twips'),
    charscalex: w('Character width', 'percent'),
    loch: w('Low ANSI characters follow', 'none', 'Says which of the fonts set for different scripts the next characters use.'),
    hich: w('High ANSI characters follow'),
    dbch: w('Two-byte characters follow'),
    rtlch: w('Right-to-left characters follow'),
    ltrch: w('Left-to-right characters follow'),
    cs: w('Character style', 'style'),
    insrsid: w('Inserted in editing session', 'rsid'),
    charrsid: w('Formatted in editing session', 'rsid'),
    // Paragraph formatting.
    pard: w('Paragraph defaults', 'none', 'Resets paragraph formatting to the default.'),
    par: w('End of paragraph'),
    s: w('Paragraph style', 'style'),
    ql: w('Aligned left'),
    qr: w('Aligned right'),
    qc: w('Centered'),
    qj: w('Justified'),
    qd: w('Distributed'),
    li: w('Left indent', 'twips'),
    ri: w('Right indent', 'twips'),
    fi: w('First line indent', 'twips'),
    lin: w('Indent at the start', 'twips'),
    rin: w('Indent at the end', 'twips'),
    sb: w('Space before', 'twips'),
    sa: w('Space after', 'twips'),
    sl: w('Line spacing', 'number', 'In twips: a positive number means at least that much, a negative one exactly that much. With \\slmult1, it’s in 240ths of a line instead.'),
    slmult: w('Line spacing is a multiple', 'flag'),
    keep: w('Keep lines together', 'flag'),
    keepn: w('Keep with next', 'flag'),
    pagebb: w('Page break before', 'flag'),
    widctlpar: w('Widow control', 'flag'),
    nowidctlpar: w('No widow control'),
    hyphpar: w('Hyphenate', 'flag'),
    outlinelevel: w('Outline level', 'number', 'The paragraph’s heading level in the outline: 0 is the top level, and 9 means none.'),
    tx: w('Tab stop at', 'twips'),
    tqr: w('Next tab stop: right'),
    tqc: w('Next tab stop: centered'),
    tqdec: w('Next tab stop: decimal'),
    tldot: w('Next tab stop: dotted leader'),
    box: w('Border around'),
    brdrt: w('Border at the top'),
    brdrb: w('Border at the bottom'),
    brdrl: w('Border at the left'),
    brdrr: w('Border at the right'),
    brdrs: w('Border: single'),
    brdrdb: w('Border: double'),
    brdrth: w('Border: thick'),
    brdrsh: w('Border: shadowed'),
    brdrdot: w('Border: dotted'),
    brdrw: w('Border width', 'twips'),
    brsp: w('Space between border and text', 'twips'),
    brdrcf: w('Border color', 'color'),
    ls: w('List', 'number', 'Which list the paragraph is in: its place in the list overrides (\\listoverridetable).'),
    ilvl: w('List level', 'number', 'Which level of its list the paragraph is at, from 0 (the top) to 8. Each level is numbered its own way, as the list’s definition says.'),
    itap: w('Table depth', 'number', 'How many tables deep the paragraph is: 0 none, 1 in a table, 2 in a table inside a table.'),
    ltrpar: w('Left to right'),
    rtlpar: w('Right to left'),
    aspalpha: w('Space between Asian and Latin text', 'flag'),
    aspnum: w('Space between Asian text and numbers', 'flag'),
    faauto: w('Font alignment: automatic'),
    adjustright: w('Adjust the right indent to the grid', 'flag'),
    pararsid: w('Paragraph from editing session', 'rsid'),
    // Breaks and special characters.
    line: w('Line break'),
    page: w('Page break'),
    sect: w('End of section'),
    column: w('Column break'),
    tab: w('Tab'),
    emdash: w('Em dash (—)'),
    endash: w('En dash (–)'),
    emspace: w('Em space'),
    enspace: w('En space'),
    qmspace: w('Quarter em space'),
    bullet: w('Bullet (•)'),
    lquote: w('Left single quote (‘)'),
    rquote: w('Right single quote (’)'),
    ldblquote: w('Left double quote (“)'),
    rdblquote: w('Right double quote (”)'),
    u: w('Unicode character', 'number', 'A character given by its Unicode number, written as a signed 16-bit number. The fallback characters after it (\\uc says how many) are skipped.'),
    chftnsep: w('Footnote separator line'),
    chpgn: w('Page number'),
    chdate: w('Date'),
    // Sections.
    sectd: w('Section defaults', 'none', 'Resets section formatting to the default.'),
    sbknone: w('Section starts: on the same page'),
    sbkpage: w('Section starts: on a new page'),
    cols: w('Columns', 'number', 'How many columns the section’s text runs in.'),
    colsx: w('Space between columns', 'twips'),
    headery: w('Header from the top', 'twips'),
    footery: w('Footer from the bottom', 'twips'),
    pgwsxn: w('Section’s page width', 'twips'),
    pghsxn: w('Section’s page height', 'twips'),
    marglsxn: w('Section’s left margin', 'twips'),
    margrsxn: w('Section’s right margin', 'twips'),
    margtsxn: w('Section’s top margin', 'twips'),
    margbsxn: w('Section’s bottom margin', 'twips'),
    pgndec: w('Page numbers: 1, 2, 3'),
    linex: w('Line numbers’ distance', 'twips'),
    endnhere: w('Endnotes at the section’s end', 'flag'),
    ltrsect: w('Section left to right'),
    sectrsid: w('Section from editing session', 'rsid'),
    // Tables.
    trowd: w('Row defaults', 'none', 'Starts a row’s definition: its cells’ right edges (\\cellx) and borders follow.'),
    trgaph: w('Half the space between cells', 'twips'),
    trleft: w('Row’s left edge', 'twips'),
    trql: w('Row aligned left'),
    trqc: w('Row centered'),
    trqr: w('Row aligned right'),
    trrh: w('Row height', 'twips'),
    trhdr: w('Header row', 'flag'),
    cellx: w('Cell’s right edge', 'twips'),
    clbrdrt: w('Cell border at the top'),
    clbrdrb: w('Cell border at the bottom'),
    clbrdrl: w('Cell border at the left'),
    clbrdrr: w('Cell border at the right'),
    clcbpat: w('Cell background', 'color'),
    clvertalt: w('Cell: text at the top'),
    clvertalc: w('Cell: text in the middle'),
    clvertalb: w('Cell: text at the bottom'),
    clmgf: w('First of merged cells'),
    clmrg: w('Merged with the cell before'),
    intbl: w('In a table', 'none', 'The paragraph is in a table cell.'),
    cell: w('End of cell'),
    row: w('End of row'),
    nestcell: w('End of cell (nested table)'),
    nestrow: w('End of row (nested table)'),
    // Pictures.
    pngblip: w('Format: PNG'),
    jpegblip: w('Format: JPEG'),
    emfblip: w('Format: EMF (enhanced metafile)'),
    wmetafile: w('Format: WMF (Windows metafile)', 'number', 'Its mapping mode: 8 (anisotropic) for nearly all.'),
    dibitmap: w('Format: bitmap (device-independent)', 'number', 'Always 0. The picture is a device-independent bitmap: a BMP file without its 14-byte header.'),
    wbitmap: w('Format: bitmap (device-dependent)', 'number', 'Always 0.'),
    macpict: w('Format: Mac PICT'),
    picw: w('Picture width (in its own units)', 'number', 'In the picture’s own units: pixels for a bitmap, hundredths of a millimeter for a metafile.'),
    pich: w('Picture height (in its own units)', 'number', 'In the picture’s own units: pixels for a bitmap, hundredths of a millimeter for a metafile.'),
    picwgoal: w('Shown width', 'twips'),
    pichgoal: w('Shown height', 'twips'),
    picscalex: w('Scaled across', 'percent'),
    picscaley: w('Scaled down', 'percent'),
    piccropl: w('Cropped at the left', 'twips'),
    piccropr: w('Cropped at the right', 'twips'),
    piccropt: w('Cropped at the top', 'twips'),
    piccropb: w('Cropped at the bottom', 'twips'),
    picbmp: w('Bitmap', 'flag'),
    picbpp: w('Bits a pixel', 'number', 'How many bits each pixel takes: 1, 4, 8 or 24.'),
    bliptag: w('Picture’s tag', 'number', 'A checksum of the picture, which Word uses to keep one copy of a picture used twice.'),
    blipuid: w('Picture’s ID'),
    picprop: w('Picture properties follow'),
    bin: w('Raw bytes follow', 'number', 'That many bytes of data follow as they are, not in hex. Anything can be in them, braces included.'),
    // Objects.
    objemb: w('Embedded object', 'none', 'The object’s data is inside the document.'),
    objlink: w('Linked object', 'none', 'The object is a link to a file elsewhere.'),
    objautlink: w('Linked object, updated by itself', 'none', 'A link that Word follows by itself.'),
    objsub: w('Subscribed object (Mac)'),
    objpub: w('Published object (Mac)'),
    objicemb: w('Embedded object (Mac)'),
    objhtml: w('HTML control'),
    objocx: w('ActiveX control', 'none', 'A control that a program on the computer draws and runs.'),
    objupdate: w('Updates by itself', 'none', 'Word updates the object when the document opens, without a click. Exploit documents use this.'),
    objw: w('Object width', 'twips'),
    objh: w('Object height', 'twips'),
    objscalex: w('Object scaled across', 'percent'),
    objscaley: w('Object scaled down', 'percent'),
    objsetsize: w('Object sets its own size'),
    rsltpict: w('Shown as a picture'),
    rsltrtf: w('Shown as RTF'),
    rslttxt: w('Shown as text'),
    // Fields.
    flddirty: w('Field to be updated', 'none', 'Word updates the field when the document opens.'),
    fldedit: w('Field edited'),
    fldlock: w('Field locked', 'none', 'Word doesn’t update it.'),
    fldpriv: w('Field private'),
    // Styles.
    sbasedon: w('Based on style', 'style'),
    snext: w('Next paragraph’s style', 'style'),
    additive: w('Adds to the paragraph style'),
    sqformat: w('Shown in the quick styles'),
    spriority: w('Order in the style list', 'number', 'Where it comes in Word’s list of styles: lower first.'),
    ssemihidden: w('Hidden in the style list'),
    sunhideused: w('Shown once used'),
    slink: w('Linked style', 'style'),
    ts: w('Table style', 'style'),
    ds: w('Section style', 'style'),
    styrsid: w('Style from editing session', 'rsid'),
    // Revision IDs and the like.
    rsid: w('Editing session', 'rsid'),
    rsidroot: w('First editing session', 'rsid'),
    // Shapes.
    shpleft: w('Shape’s left', 'twips'),
    shptop: w('Shape’s top', 'twips'),
    shpright: w('Shape’s right', 'twips'),
    shpbottom: w('Shape’s bottom', 'twips'),
    shpwr: w('Text wraps around the shape', 'number', '1 above and below, 2 around, 3 none (in front or behind), 4 tight, 5 through.'),
    shpz: w('Shape’s stacking order', 'number', 'Its place in the stack of shapes: higher numbers are nearer the front.'),
    // Lists (Word 97 and later).
    listid: w('List ID', 'plain', 'The list’s ID. Entries in the list overrides (\\listoverridetable) use it to refer to the list.'),
    listtemplateid: w('List template ID', 'plain', 'The ID of the template the list was made from.'),
    levelnfc: w('Numbering style', 'number', '0 1, 2, 3; 1 I, II, III; 2 i, ii, iii; 3 A, B, C; 4 a, b, c; 23 bullets.'),
    levelstartat: w('Starts at', 'number', 'The number the level’s first item gets.'),
    leveltext: w('Number’s text'),
    levelnumbers: w('Where the numbers go'),
    pnlvlblt: w('Bulleted'),
    pnlvlbody: w('Numbered'),
    pntxtb: w('Text before the number'),
    pntxta: w('Text after the number'),
    pnindent: w('Number’s indent', 'twips'),
    pnstart: w('Numbering starts at', 'number', 'The number the first paragraph gets.'),
    pnf: w('Number’s font', 'font'),
    // Fonts for scripts, and theme fonts.
    af: w('Font (other scripts)', 'font', 'The font for right-to-left or East Asian text in the same run.'),
    fcs: w('Font kind for complex scripts', 'number', '0 low ANSI, 1 complex scripts.'),
    fbidis: w('Family: right to left'),
    faroman: w('Font alignment: roman (baseline)'),
    fet: w('Footnotes and endnotes', 'number', '0 footnotes only, 1 endnotes only, 2 both.'),
    flomajor: w('Theme font: headings (Latin)'),
    flominor: w('Theme font: body (Latin)'),
    fhimajor: w('Theme font: headings (high ANSI)'),
    fhiminor: w('Theme font: body (high ANSI)'),
    fdbmajor: w('Theme font: headings (East Asian)'),
    fdbminor: w('Theme font: body (East Asian)'),
    fbimajor: w('Theme font: headings (right to left)'),
    fbiminor: w('Theme font: body (right to left)'),
    themelang: w('Theme language', 'lang'),
    themelangfe: w('Theme language (East Asian)', 'lang'),
    themelangcs: w('Theme language (complex scripts)', 'lang'),
    nextcset: w('Character set: NeXT', 'none', 'Text is in NeXTSTEP’s character set (NeXT’s and Apple’s editors).'),
    cocoartf: w('Written by Apple’s Cocoa text system', 'number', 'Its version (TextEdit and other Mac programs).'),
    // The built-in styles list (\latentstyles).
    lsdstimax: w('Built-in styles', 'number', 'How many built-in styles Word has. The ones listed after it are the exceptions.'),
    lsdlockeddef: w('Built-in styles locked by default', 'flag'),
    lsdlockedexcept: w('Built-in styles that differ', 'none', 'A built-in style whose settings differ from the defaults: its settings, then its name.'),
    lsdlocked: w('Locked', 'flag'),
    lsdpriority: w('Order in the style list', 'number', 'Where it comes in Word’s list of styles: lower first.'),
    lsdprioritydef: w('Default order in the style list', 'number', 'Where styles not listed come in Word’s list of styles.'),
    lsdunhideused: w('Shown once used', 'flag'),
    lsdunhideuseddef: w('Shown once used, by default', 'flag'),
    lsdsemihidden: w('Hidden in the style list', 'flag'),
    lsdsemihiddendef: w('Hidden in the style list, by default', 'flag'),
    lsdqformat: w('Shown in the quick styles', 'flag'),
    lsdqformatdef: w('Shown in the quick styles, by default', 'flag'),
    slocked: w('Style locked', 'flag'),
    noqfpromote: w('Don’t promote quick styles'),
    // Index entries.
    xe: w('Index entry', 'none', 'Text to go in the document’s index; not shown in the text.'),
    bxe: w('Index entry’s page in bold'),
    ixe: w('Index entry’s page in italic'),
    txe: w('Index entry’s text instead of a page'),
    // Word 6's numbering.
    pnhang: w('Number hangs out'),
    pnlvlcont: w('Numbering skipped for this paragraph'),
    pndec: w('Numbers: 1, 2, 3'),
    pnucrm: w('Numbers: I, II, III'),
    pnlcrm: w('Numbers: i, ii, iii'),
    pnucltr: w('Numbers: A, B, C'),
    pnlcltr: w('Numbers: a, b, c'),
    // Lists.
    leveljc: w('Number’s alignment', 'number', '0 left, 1 centered, 2 right.'),
    levelfollow: w('After the number', 'number', '0 a tab, 1 a space, 2 nothing.'),
    listoverride: w('List as used'),
    listoverridecount: w('Levels it overrides', 'number', 'How many of the list’s levels this override changes; 0 for none.'),
    // Paragraphs, sections, pages.
    qnatural: w('Aligned as the text runs'),
    noline: w('No line numbers'),
    cgrid: w('Character grid'),
    hyphen: w('Hyphenate', 'flag'),
    hyphlead: w('Hyphenation: letters before the break', 'number', 'At least this many letters before a hyphen.'),
    hyphtrail: w('Hyphenation: letters after the break', 'number', 'At least this many letters after a hyphen.'),
    hyphmax: w('Hyphenation: lines in a row at most', 'number', 'At most this many lines in a row end in a hyphen; 0 is no limit.'),
    chbrdr: w('Border around the characters'),
    shading: w('Shading', 'number', 'In hundredths of a percent.'),
    cbpat: w('Background pattern color', 'color'),
    background: w('Page background', 'none', 'The page’s background: a shape filling it.'),
    pgdsc: w('Page style', 'number', 'The page style’s number in the page styles table (\\pgdsctbl).'),
    pgdscuse: w('Page style’s use', 'number', 'Flags that say which of its settings are used.'),
    pgdscnxt: w('Next page style', 'number', 'The style the next page uses, by its number in \\pgdsctbl.'),
    pgdscno: w('Page style used', 'number', 'The style this section uses, by its number in \\pgdsctbl.'),
    pgbrdrhead: w('Page border around the header'),
    pgbrdrfoot: w('Page border around the footer'),
    binfsxn: w('Paper tray for the first page', 'number', 'The printer’s tray number, as the printer driver numbers its trays.'),
    binsxn: w('Paper tray', 'number', 'The printer’s tray number, as the printer driver numbers its trays.'),
    sectunlocked: w('Section not protected', 'flag'),
    sectdefaultcl: w('Section’s default character grid'),
    sectlinegrid: w('Line grid', 'twips'),
    aftnstart: w('Endnotes start at', 'number', 'The number the first endnote gets.'),
    aftnrstcont: w('Endnote numbers run on'),
    aftnnrlc: w('Endnotes: i, ii, iii'),
    aftnnar: w('Endnotes: 1, 2, 3'),
    aendnotes: w('Endnotes at the section’s end'),
    ftnstart: w('Footnotes start at', 'number', 'The number the first footnote gets.'),
    ftnrstcont: w('Footnote numbers run on'),
    ftnrestart: w('Footnote numbers restart each section'),
    ftnnar: w('Footnotes: 1, 2, 3'),
    sftnbj: w('Section’s footnotes at the page’s bottom'),
    vieww: w('Window width', 'twips'),
    viewh: w('Window height', 'twips'),
    readonlydoc: w('Read only'),
    doctype: w('Kind of document', 'number', '0 general, 1 letter, 2 email.'),
    defchp: w('Default character formatting', 'none', 'The formatting that \\plain resets characters to.'),
    defpap: w('Default paragraph formatting', 'none', 'The formatting that \\pard resets paragraphs to.'),
    // Shapes and frames.
    shpbypara: w('Shape placed by the paragraph'),
    shpbyignore: w('Shape’s top: as its properties say'),
    shpbxcolumn: w('Shape placed by the column'),
    shpbxignore: w('Shape’s left: as its properties say'),
    shpwrk: w('Text wraps on', 'number', '0 both sides, 1 left, 2 right, 3 the wider side.'),
    wrapdefault: w('Frame wraps as by default'),
    flymaincnt: w('In the main text'),
    flyanchor: w('Anchored', 'number', 'What the frame is placed by: 0 the page, 1 the margin, 2 the paragraph.'),
    flycntnt: w('Frame’s content'),
    // Tables and table styles.
    tblind: w('Table’s indent', 'twips'),
    tblindtype: w('Table’s indent kind', 'number', 'The units \\tblind is in: 3 twips, 2 fiftieths of a percent, 0 none.'),
    trpaddl: w('Cell padding at the left', 'twips'),
    trpaddr: w('Cell padding at the right', 'twips'),
    trpaddt: w('Cell padding at the top', 'twips'),
    trpaddb: w('Cell padding at the bottom', 'twips'),
    trpaddfl: w('Left padding’s units', 'number', '3 means twips; 0 means not set.'),
    trpaddfr: w('Right padding’s units', 'number', '3 means twips; 0 means not set.'),
    trpaddft: w('Top padding’s units', 'number', '3 means twips; 0 means not set.'),
    trpaddfb: w('Bottom padding’s units', 'number', '3 means twips; 0 means not set.'),
    trcbpat: w('Row background', 'color'),
    trcfpat: w('Row pattern color', 'color'),
    tsrowd: w('Table style’s row defaults'),
    tsvertalt: w('Table style: text at the top'),
    tscellwidthfts: w('Table style: cell width’s units', 'number', '3 twips, 2 fiftieths of a percent, 1 automatic, 0 not set.'),
    tsbrdrt: w('Table style: border at the top'),
    tsbrdrb: w('Table style: border at the bottom'),
    tsbrdrl: w('Table style: border at the left'),
    tsbrdrr: w('Table style: border at the right'),
    tsbrdrh: w('Table style: inside horizontal border'),
    tsbrdrv: w('Table style: inside vertical border'),
    tsbrdrdgl: w('Table style: diagonal border (down)'),
    tsbrdrdgr: w('Table style: diagonal border (up)'),
    // Fields, XML, revisions.
    xmlns: w('XML namespace', 'number', 'Its place in the XML namespaces table (\\xmlnstbl).'),
    trackmoves: w('Track moves', 'flag'),
    trackformatting: w('Track formatting', 'flag'),
    gray: w('Gray (old)'),
    saveprevpict: w('Keeps the picture from before'),
    outdisponlyhtml: w('Shown only in HTML'),
    path: w('Path'),
    // Equations' settings (\mmathPr).
    mmathFont: w('Equations’ font', 'font'),
    mbrkBin: w('Break at binary operators', 'number', 'Where an equation breaks at + or −: 0 before, 1 after, 2 repeated on both lines.'),
    mbrkBinSub: w('Minus after a break', 'number', 'How a minus is written when an equation breaks at it.'),
    msmallFrac: w('Small fractions', 'flag'),
    mdispDef: w('Equations displayed', 'flag'),
    mlMargin: w('Equations’ left margin', 'twips'),
    mrMargin: w('Equations’ right margin', 'twips'),
    mdefJc: w('Equations’ alignment', 'number', '1 centered as a group, 2 centered, 3 left, 4 right.'),
    mwrapIndent: w('Equations’ wrap indent', 'twips'),
    mintLim: w('Integral limits', 'number', 'Where an integral’s limits go: 0 above and below, 1 at the side.'),
    mnaryLim: w('Limits of large operators', 'number', 'Where a sum’s or product’s limits go: 0 above and below, 1 at the side.'),
};

/**
 * Word's compatibility settings: how it lays text out to match an older version or another program. None of them
 * changes the text.
 */
const COMPATIBILITY = new Set(
    'donotembedsysfont relyonvml donotembedlingdata grfdocevents validatexml showplaceholdtext ignoremixedcontent saveinvalidxml showxmlerrors expshrtn noultrlspc dntblnsbdb nospaceforul horzdoc dgmargin dghspace dgvspace dghorigin dgvorigin dghshow dgvshow jexpand splytwnine ftnlytwnine htmautsp nolnhtadjtbl useltbaln alntblind lytcalctblwd lyttblrtgr lnbrkrule nobrkwrptbl snaptogridincell allowfieldendsel wrppunct asianbrkrule newtblstyruls nogrowautofit usenormstyforlist noindnmbrts felnbrelev nocxsptable indrlsweleven noafcnsttbl afelev utinl hwelev spltpgpar notcvasp notbrkcnstfrctbl notvatxbx krnprsnet cachedcolbal nouicompat wgrffmtfilter nofeaturethrottle ilfomacatclnup contextualspace trftsWidthB trftsWidth trwWidth trwWidthB'.split(
        ' '
    )
);
for (const name of COMPATIBILITY) WORDS[name] ??= w('Compatibility setting', 'number', 'How Word lays text out, to match an older version or another program; it doesn’t change the text.');

/** Languages (Windows LCIDs) RTF documents most often give. */
const LANGUAGES: Record<number, string> = {
    1024: 'none (not checked)',
    1025: 'Arabic',
    1028: 'Chinese (Taiwan)',
    1029: 'Czech',
    1030: 'Danish',
    1031: 'German',
    1032: 'Greek',
    1033: 'English (US)',
    1034: 'Spanish',
    1035: 'Finnish',
    1036: 'French',
    1037: 'Hebrew',
    1038: 'Hungarian',
    1040: 'Italian',
    1041: 'Japanese',
    1042: 'Korean',
    1043: 'Dutch',
    1044: 'Norwegian',
    1045: 'Polish',
    1046: 'Portuguese (Brazil)',
    1049: 'Russian',
    1053: 'Swedish',
    1055: 'Turkish',
    1081: 'Hindi',
    2052: 'Chinese (PRC)',
    2057: 'English (UK)',
    2070: 'Portuguese',
    3082: 'Spanish (modern)',
};

const CODE_PAGES: Record<number, string> = {
    437: 'US (DOS)',
    850: 'Western (DOS)',
    874: 'Thai',
    932: 'Japanese (Shift JIS)',
    936: 'Chinese (simplified, GBK)',
    949: 'Korean',
    950: 'Chinese (traditional, Big5)',
    1250: 'Central European',
    1251: 'Cyrillic',
    1252: 'Western European',
    1253: 'Greek',
    1254: 'Turkish',
    1255: 'Hebrew',
    1256: 'Arabic',
    1257: 'Baltic',
    1258: 'Vietnamese',
    10000: 'Mac Roman',
    10001: 'Mac Japanese',
};

const twips = (t: number) => {
    const pt = t / 20;
    return `${Number.isInteger(pt) ? pt : pt.toFixed(1)} pt${Math.abs(t) >= 720 ? ` (${(t / 1440).toFixed(2).replace(/\.?0+$/, '')} in)` : ''}`;
};

/** A control word in words: what it is, what its number means, and more about it. */
export function describeWord(
    name: string,
    param: number | null,
    names: { font: (n: number) => string | undefined; color: (n: number) => string | undefined }
): { label: string; value: string; note?: string } {
    // RTF's words are lower case; Outlook writes \ANSI, and readers take it as \ansi.
    const lower = WORDS[name] ? null : WORDS[name.toLowerCase()];
    if (lower) {
        const d = describeWord(name.toLowerCase(), param, names);
        return { ...d, note: `${d.note ? `${d.note} ` : ''}Written in capitals, where RTF’s words are lower case: readers take it as \\${name.toLowerCase()}.` };
    }
    const word = WORDS[name];
    if (!word) return { label: `\\${name}`, value: param === null ? '' : String(param), note: 'A control word not described here. A reader skips control words it doesn’t know.' };
    const p = param ?? 0;
    let value = '';
    switch (word.kind) {
        case 'flag':
            value = param === null || param !== 0 ? 'on' : 'off';
            break;
        case 'twips':
            value = twips(p);
            break;
        case 'half':
            value = `${p / 2} pt`;
            break;
        case 'percent':
            value = `${p}%`;
            break;
        case 'number':
            value = param === null ? '' : p.toLocaleString('en-US');
            break;
        case 'plain':
            value = param === null ? '' : String(p);
            break;
        case 'font': {
            const f = names.font(p);
            value = `${p}${f ? ` (${f})` : ''}`;
            break;
        }
        case 'color': {
            const c = names.color(p);
            value = `${p}${p === 0 ? ' (auto)' : c ? ` (${c})` : ''}`;
            break;
        }
        case 'lang':
            value = `${p}${LANGUAGES[p] ? ` (${LANGUAGES[p]})` : ''}`;
            break;
        case 'codepage':
            value = `${p}${CODE_PAGES[p] ? ` (${CODE_PAGES[p]})` : ''}`;
            break;
        case 'style':
        case 'rsid':
            value = `${p}`;
            break;
        default:
            value = '';
    }
    // What the number is, for words whose number points at something or is in units of its own.
    const about: Partial<Record<Kind, string>> = {
        font: `The number is the font’s place in the font table (\\fonttbl), where it’s written as \\f${p}.`,
        color: `The number is the color’s place in the color table (\\colortbl), counting from 0: ${p === 0 ? '0 means “auto”, the color Word picks.' : `the ${ordinal(p + 1)} color there (0 means “auto”).`}`,
        style: `The number is the style’s place in the style sheet (\\stylesheet), where it’s written as \\s${p} (or \\cs, \\ts or \\ds for a character, table or section style).`,
        rsid: 'The number is an editing session’s ID, as listed in the revision table (\\rsidtbl). Word gives each editing session an ID, so it can merge copies of the document later.',
        twips: 'In twips: a twentieth of a point, 1,440 to an inch.',
        half: `In half points: ${p} is ${p / 2} pt.`,
        percent: 'A percentage: 100 means unchanged.',
        lang: 'The number is a Windows language ID (an LCID): 1033, for example, is English (US).',
        codepage: 'The number is a Windows code page, which says which character each byte from 128 to 255 stands for.',
        flag: 'On when it has no number or any number but 0; off when it’s 0.',
    };
    const notes = [word.note, param !== null ? about[word.kind] : undefined].filter(Boolean);
    return { label: word.label, value, ...(notes.length ? { note: notes.join(' ') } : {}) };
}

/** Outlook's \htmltag number in words ([MS-OXRTFEX] 2.1.3.1.4.1): where the HTML goes, what kind of tag, and its flags. */
export function htmlTagParameter(n: number): string {
    const where = ['in the body', 'in the head', 'in <html>', 'outside <html>'][n & 3];
    const kinds = [
        'text',
        '<html>',
        '<head>',
        '<body>',
        '<p>',
        'a tag that starts a paragraph',
        'a tag that ends a paragraph',
        '<br>',
        '<pre>',
        '<font>',
        'a heading',
        '<title>',
        '<plain>',
        'reserved',
        'reserved',
        'another tag',
    ];
    const kind = kinds[(n >> 4) & 15];
    return `${kind}, ${where}${n & 4 ? ', in a paragraph' : ''}${n & 8 ? ', closing' : ''}`;
}

/** 1st, 2nd, 3rd, 4th… */
function ordinal(n: number): string {
    const last = n % 100 >= 11 && n % 100 <= 13 ? 0 : n % 10;
    return `${n.toLocaleString('en-US')}${last === 1 ? 'st' : last === 2 ? 'nd' : last === 3 ? 'rd' : 'th'}`;
}
