/**
 * What the File Information Block of a Word document points to ([MS-DOC] 2.5.6 to 2.5.11): for each pair of fields
 * fcX (where X starts) and lcbX (how many bytes it takes), the spec's name, a plain name and what X is. They're in
 * the table stream (0Table or 1Table), except where marked "in WordDocument". Word 6.0 and 95 have the first 62 of
 * Word 97's pairs, all in the WordDocument stream, as LibreOffice's Word importer reads them (facts only).
 */

/** "-": Word ignores it. "old": a cache older versions of Word kept, which Word ignores. */
const IGNORED = 'Word ignores it: nothing is kept there.';
const CACHE = 'A cache older versions of Word kept, which Word ignores now.';

export interface FibPart {
    term: string;
    name: string;
    note: string;
    /** Where it is: the table stream, or the WordDocument stream. */
    inWord?: boolean;
}

const parse = (text: string): FibPart[] =>
    text
        .trim()
        .split('\n')
        .map((line) => {
            const [term, name, note = '-'] = line.split('|');
            const inWord = note.startsWith('W:');
            const said = inWord ? note.slice(2) : note;
            return { term, name, note: said === '-' ? IGNORED : said === 'old' ? CACHE : said, ...(inWord ? { inWord } : {}) };
        });

/** Word 97's ([MS-DOC] 2.5.6 FibRgFcLcb97). After PlcfBteLvc come 8 bytes that aren't a pair: when it was last saved. */
export const FIB_97 = parse(`
StshfOrig|Style sheet, first copy
Stshf|Style sheet|The styles: their names, what they’re based on, and their formatting.
PlcffndRef|Footnote marks|Where each footnote’s mark is in the text, and whether it’s numbered by itself.
PlcffndTxt|Footnotes’ text|Where each footnote’s text is.
PlcfandRef|Comments’ marks|Where each comment is in the text, with its author’s initials.
PlcfandTxt|Comments’ text|Where each comment’s text is.
PlcfSed|Sections|Where each section ends, and where its formatting is.
PlcPad|Outline state
PlcfPhe|Paragraph heights|Paragraphs’ heights, kept to lay out the text faster. Word ignores it.
SttbfGlsy|AutoText names|The names of the AutoText entries kept in the document.
PlcfGlsy|AutoText entries|Where each AutoText entry’s text is.
PlcfHdd|Headers and footers|Where each header’s and footer’s text is.
PlcfBteChpx|Character formatting’s pages|Where the text’s character formatting is: each run of text, and the 512-byte page with its formatting.
PlcfBtePapx|Paragraph formatting’s pages|Where the text’s paragraph formatting is: each run of paragraphs, and the 512-byte page with its formatting.
PlcfSea|Unused
SttbfFfn|Fonts|The fonts the document uses.
PlcfFldMom|Fields in the text|Where each field’s marks are in the main text, and what kind of field it is.
PlcfFldHdr|Fields in headers|Where each field’s marks are in the headers and footers.
PlcfFldFtn|Fields in footnotes|Where each field’s marks are in the footnotes.
PlcfFldAtn|Fields in comments|Where each field’s marks are in the comments.
PlcfFldMcr|Fields in macros
SttbfBkmk|Bookmarks’ names|The names of the document’s bookmarks.
PlcfBkf|Bookmarks’ starts|Where each bookmark starts in the text.
PlcfBkl|Bookmarks’ ends|Where each bookmark ends in the text.
Cmds|Customized commands|Menus, toolbars and keys changed for this document, and what they run.
Unused1|Unused
SttbfMcr|Macros’ names
PrDrvr|Printer|The printer’s driver, port and name.
PrEnvPort|Printer settings, portrait|The printer’s settings for portrait pages.
PrEnvLand|Printer settings, landscape|The printer’s settings for landscape pages.
Wss|Selection|What was selected in the text when it was saved.
Dop|Document settings|The document’s settings: its options, page layout and statistics.
SttbfAssoc|Linked names|The template’s path, the title, author and other strings that go with the document.
Clx|Piece table|Where the text is: the pieces it’s in, in the WordDocument stream, and any formatting they share.
PlcfPgdFtn|Unused
AutosaveSource|Unused
GrpXstAtnOwners|Comments’ authors|The names of those who wrote comments.
SttbfAtnBkmk|Comments’ bookmarks|The bookmarks that say which text each comment is about.
Unused2|Unused
Unused3|Unused
PlcSpaMom|Shapes in the text|Where each drawn shape is anchored in the main text, and where it is on the page.
PlcSpaHdr|Shapes in headers|Where each drawn shape is anchored in the headers and footers.
PlcfAtnBkf|Comments’ bookmarks’ starts|Where the text each comment is about starts.
PlcfAtnBkl|Comments’ bookmarks’ ends|Where the text each comment is about ends.
Pms|Mail merge|Where a print merge was, when it was saved.
FormFldSttbs|Unused
PlcfendRef|Endnote marks|Where each endnote’s mark is in the text, and whether it’s numbered by itself.
PlcfendTxt|Endnotes’ text|Where each endnote’s text is.
PlcfFldEdn|Fields in endnotes|Where each field’s marks are in the endnotes.
Unused4|Unused
DggInfo|Drawings|The drawn shapes and pictures, as Office Drawing records ([MS-ODRAW]).
SttbfRMark|Revisions’ authors|The names of those who made tracked changes or comments.
SttbfCaption|Captions|The kinds of caption defined in the document.
SttbfAutoCaption|Automatic captions|The captions Word adds by itself to new objects.
PlcfWkb|Master document|The document’s subdocuments, when it’s a master document.
PlcfSpl|Spelling|Which stretches of text were spell-checked, and how they did.
PlcftxbxTxt|Text boxes’ text|Which stretch of the text box text is in which text box.
PlcfFldTxbx|Fields in text boxes|Where each field’s marks are in the text boxes.
PlcfHdrtxbxTxt|Header text boxes’ text|Which stretch of the header text box text is in which text box.
PlcffldHdrTxbx|Fields in header text boxes|Where each field’s marks are in the headers’ text boxes.
StwUser|Variables|The document’s variables, and its macros’ digital signature.
SttbTtmbd|Embedded fonts|The TrueType fonts kept in the document.
CookieData|Smart tag data|Data for smart tags. Word may ignore it.
PgdMotherOldOld|Page layout (oldest)|old
BkdMotherOldOld|Text breaks (oldest)|old
PgdFtnOldOld|Footnote layout (oldest)|old
BkdFtnOldOld|Footnote breaks (oldest)|old
PgdEdnOldOld|Endnote layout (oldest)|old
BkdEdnOldOld|Endnote breaks (oldest)|old
SttbfIntlFld|Unused
RouteSlip|Routing slip|Who the document was to be sent to, in turn. Word ignores it.
SttbSavedBy|Saved by|Who saved the document, and where, for the last saves. Word ignores it, but it can tell who had the file.
SttbFnm|Linked files|The other files the document refers to.
PlfLst|Lists|How each list is numbered and indented, level by level.
PlfLfo|List overrides|Changes to lists, for the paragraphs that use them.
PlcfTxbxBkd|Text box breaks|Where the text box text breaks from one linked text box to the next.
PlcfTxbxHdrBkd|Header text box breaks|Where the header text box text breaks from one linked text box to the next.
DocUndoWord9|Undo (Word 2000)|W:Undo information for one version of Word, in the WordDocument stream. Word ignores it.
RgbUse|Undo|W:Undo information for one version of Word, in the WordDocument stream. Word ignores it.
Usp|Undo|W:Undo information for one version of Word, in the WordDocument stream. Word ignores it.
Uskf|Undo|Undo information for one version of Word. Word ignores it.
PlcupcRgbUse|Undo’s places|Undo information for one version of Word. Word ignores it.
PlcupcUsp|Undo’s places|Undo information for one version of Word. Word ignores it.
SttbGlsyStyle|AutoText styles|The styles the AutoText entries use.
Plgosl|Grammar options|The grammar checker’s settings.
Plcocx|ActiveX controls|The ActiveX controls in the document.
PlcfBteLvc|Numbering cache|old
PlcfLvcPre10|List cache|old
PlcfAsumy|AutoSummary|What AutoSummary rated each stretch of text.
PlcfGram|Grammar|Which stretches of text were grammar-checked, and how they did.
SttbListNames|List names|The names LISTNUM fields give lists.
SttbfUssr|Undo|Undo information for one version of Word. Word ignores it.
`);

/** Word 2000's additions ([MS-DOC] 2.5.7 FibRgFcLcb2000). */
export const FIB_2000 = parse(`
PlcfTch|Table characters|old
RmdThreading|Mail threads|The messages the document was sent in, and their authors.
Mid|Message ID|The ID of the message the document came in. Word ignores it.
SttbRgtplc|List styles|The styles of the document’s lists.
MsoEnvelope|Mail envelope|The envelope used to send the document by mail.
PlcfLad|Language detection|Which stretches of text had their language detected.
RgDofr|Frames|Frame sets and list styles.
Plcosl|Spelling options|The spell checker’s settings.
PlcfCookieOld|Smart tags (old)|Smart tag data in an older form. Word may ignore it.
PgdMotherOld|Page layout (old)|old
BkdMotherOld|Text breaks (old)|old
PgdFtnOld|Footnote layout (old)|old
BkdFtnOld|Footnote breaks (old)|old
PgdEdnOld|Endnote layout (old)|old
BkdEdnOld|Endnote breaks (old)|old
`);

/** Word 2002's ([MS-DOC] 2.5.8 FibRgFcLcb2002). */
export const FIB_2002 = parse(`
Unused1|Unused
PlcfPgp|HTML blocks|Paragraphs that came from HTML blocks.
Plcfuim|Input methods|Which input method typed each stretch of text.
PlfguidUim|Input methods’ IDs|The IDs of the input methods used.
AtrdExtra|Comments’ more|More about each comment: when, and what it answers.
Plrsid|Editing sessions|The IDs of the sessions the document was edited in.
SttbfBkmkFactoid|Smart tags’ bookmarks|The bookmarks smart tags use.
PlcfBkfFactoid|Smart tags’ starts|Where each smart tag starts.
Plcfcookie|Smart tags|Smart tag data. Word may ignore it.
PlcfBklFactoid|Smart tags’ ends|Where each smart tag ends.
FactoidData|Smart tag recognizers|Which recognizers found the smart tags.
DocUndo|Undo|W:Undo information for one version of Word, in the WordDocument stream. Word ignores it.
SttbfBkmkFcc|Format checker’s bookmarks|The bookmarks the format consistency checker uses.
PlcfBkfFcc|Format checker’s starts|Where each of the format checker’s bookmarks starts.
PlcfBklFcc|Format checker’s ends|Where each of the format checker’s bookmarks ends.
SttbfbkmkBPRepairs|Repairs’ bookmarks|The bookmarks for repairs Word made to the document.
PlcfbkfBPRepairs|Repairs’ starts|Where each repair starts.
PlcfbklBPRepairs|Repairs’ ends|Where each repair ends.
PmsNew|Mail merge|Where a print merge was, when it was saved.
ODSO|Mail merge’s data|The data source for a mail merge.
PlcfpmiOldXP|Paragraph marks (old)|old
PlcfpmiNewXP|Paragraph marks (old)|old
PlcfpmiMixedXP|Paragraph marks (old)|old
Unused2|Unused
Plcffactoid|Smart tag checks|Which stretches of text were checked for smart tags.
PlcflvcOldXP|LISTNUM cache (old)|old
PlcflvcNewXP|LISTNUM cache (old)|old
PlcflvcMixedXP|LISTNUM cache (old)|old
`);

/** Word 2003's ([MS-DOC] 2.5.9 FibRgFcLcb2003). */
export const FIB_2003 = parse(`
Hplxsdr|XML schemas|The XML schemas the document refers to.
SttbfBkmkSdt|Content controls’ bookmarks|The bookmarks content controls use.
PlcfBkfSdt|Content controls’ starts|Where each content control starts.
PlcfBklSdt|Content controls’ ends|Where each content control ends.
CustomXForm|XML style sheet|The path of the XSL style sheet to apply when it’s saved as XML.
SttbfBkmkProt|Protected ranges’ bookmarks|The bookmarks for ranges only some people may edit.
PlcfBkfProt|Protected ranges’ starts|Where each protected range starts.
PlcfBklProt|Protected ranges’ ends|Where each protected range ends.
SttbProtUser|Protected ranges’ editors|Who may edit the protected ranges.
Unused|Unused
PlcfpmiOld|Paragraph marks (old)|old
PlcfpmiOldInline|Paragraph marks (old)|old
PlcfpmiNew|Paragraph marks (old)|old
PlcfpmiNewInline|Paragraph marks (old)|old
PlcflvcOld|LISTNUM cache (old)|old
PlcflvcOldInline|LISTNUM cache (old)|old
PlcflvcNew|LISTNUM cache (old)|old
PlcflvcNewInline|LISTNUM cache (old)|old
PgdMother|Page layout|old
BkdMother|Text breaks|old
AfdMother|Authors’ filter|old
PgdFtn|Footnote layout|old
BkdFtn|Footnote breaks|old
AfdFtn|Footnote authors’ filter|old
PgdEdn|Endnote layout|old
BkdEdn|Endnote breaks|old
AfdEdn|Endnote authors’ filter|old
Afd|Authors’ filter|old
`);

/** Word 2007's ([MS-DOC] 2.5.10 FibRgFcLcb2007): none of them is used. */
export const FIB_2007 = parse(`
Plcfmthd|Unused
SttbfBkmkMoveFrom|Unused
PlcfBkfMoveFrom|Unused
PlcfBklMoveFrom|Unused
SttbfBkmkMoveTo|Unused
PlcfBkfMoveTo|Unused
PlcfBklMoveTo|Unused
Unused1|Unused
Unused2|Unused
Unused3|Unused
SttbfBkmkArto|Unused
PlcfBkfArto|Unused
PlcfBklArto|Unused
ArtoData|Unused
Unused4|Unused
Unused5|Unused
Unused6|Unused
OssTheme|Unused
ColorSchemeMapping|Unused
`);

/** How many pairs each version of the format has, by the FIB's nFib ([MS-DOC] 2.5.1, cbRgFcLcb). */
export const PAIRS_BY_VERSION: [nFib: number, pairs: number, version: string][] = [
    [0x00c1, 93, 'Word 97'],
    [0x00d9, 108, 'Word 2000'],
    [0x0101, 136, 'Word 2002'],
    [0x010c, 164, 'Word 2003'],
    [0x0112, 183, 'Word 2007'],
];

/** The ftModified field: where it is among Word 97's pairs (after PlcfBteLvc), and Word 97's pairs before it. */
export const MODIFIED_AFTER = FIB_97.findIndex((p) => p.term === 'PlcfBteLvc') + 1;

/**
 * The type of the structure each pair points to, where [MS-DOC] names one: "An STSH that specifies the style sheet" for
 * fcStshf. The rest are named by their place's term, fcX.
 */
// prettier-ignore
export const STRUCTURE_TYPES: Record<string, string> = { Stshf: 'STSH', PlcffndRef: 'PlcffndRef', PlcffndTxt: 'PlcffndTxt', PlcfandRef: 'PlcfandRef', PlcfandTxt: 'PlcfandTxt', PlcfSed: 'PlcfSed', PlcfPhe: 'Plc', SttbfGlsy: 'SttbfGlsy', PlcfGlsy: 'PlcfGlsy', PlcfBteChpx: 'PlcBteChpx', PlcfBtePapx: 'PlcBtePapx', SttbfFfn: 'SttbfFfn', PlcfFldMom: 'Plcfld', PlcfFldHdr: 'Plcfld', PlcfFldFtn: 'Plcfld', PlcfFldAtn: 'Plcfld', SttbfBkmk: 'SttbfBkmk', PlcfBkf: 'Plcfbkf', PlcfBkl: 'Plcfbkl', PrDrvr: 'PrDrvr', PrEnvPort: 'PrEnvPort', PrEnvLand: 'PrEnvLand', Wss: 'Selsf', Dop: 'Dop', SttbfAssoc: 'SttbfAssoc', Clx: 'Clx', GrpXstAtnOwners: 'XSTs', SttbfAtnBkmk: 'SttbfAtnBkmk', PlcSpaMom: 'PlcfSpa', PlcSpaHdr: 'PlcfSpa', PlcfAtnBkf: 'Plcfbkf', PlcfAtnBkl: 'Plcfbkl', Pms: 'Pms', PlcfendRef: 'PlcfendRef', PlcfendTxt: 'PlcfendTxt', PlcfFldEdn: 'Plcfld', DggInfo: 'OfficeArtContent', SttbfRMark: 'SttbfRMark', SttbfCaption: 'SttbfCaption', SttbfAutoCaption: 'SttbfAutoCaption', PlcfWkb: 'PlcfWKB', PlcfSpl: 'Plcfspl', PlcftxbxTxt: 'PlcftxbxTxt', PlcfFldTxbx: 'Plcfld', PlcfHdrtxbxTxt: 'PlcfHdrtxbxTxt', PlcffldHdrTxbx: 'Plcfld', CookieData: 'RgCdb', RouteSlip: 'RouteSlip', SttbSavedBy: 'SttbSavedBy', SttbFnm: 'SttbFnm', PlfLst: 'PlfLst', PlfLfo: 'PlfLfo', PlcfTxbxBkd: 'PlcfTxbxBkd', PlcfTxbxHdrBkd: 'PlcfTxbxHdrBkd', PlcupcRgbUse: 'Plc', PlcupcUsp: 'Plc', SttbGlsyStyle: 'SttbGlsyStyle', Plgosl: 'PlfGosl', Plcocx: 'RgxOcxInfo', PlcfAsumy: 'PlcfAsumy', PlcfGram: 'Plcfgram', SttbListNames: 'SttbListNames', PlcfTch: 'PlcfTch', RmdThreading: 'RmdThreading', SttbRgtplc: 'SttbRgtplc', MsoEnvelope: 'MsoEnvelopeCLSID', PlcfLad: 'Plcflad', Plcosl: 'PlfCosl', PlcfCookieOld: 'PlcfcookieOld', PlcfPgp: 'PGPArray', Plcfuim: 'Plcfuim', PlfguidUim: 'PlfguidUim', AtrdExtra: 'AtrdExtra', Plrsid: 'PLRSID', SttbfBkmkFactoid: 'SttbfBkmkFactoid', PlcfBkfFactoid: 'Plcfbkfd', Plcfcookie: 'Plcfcookie', PlcfBklFactoid: 'Plcfbkld', FactoidData: 'SmartTagData', SttbfBkmkFcc: 'SttbfBkmkFcc', PlcfBkfFcc: 'Plcfbkfd', PlcfBklFcc: 'Plcfbkld', SttbfbkmkBPRepairs: 'SttbfBkmkBPRepairs', PlcfbkfBPRepairs: 'Plcfbkf', PlcfbklBPRepairs: 'Plcfbkl', Plcffactoid: 'Plcffactoid', Hplxsdr: 'Hplxsdr', SttbfBkmkSdt: 'SttbfBkmkSdt', PlcfBkfSdt: 'Plcbkfd', PlcfBklSdt: 'Plcbkld', SttbfBkmkProt: 'SttbfBkmkProt', PlcfBkfProt: 'Plcbkf', PlcfBklProt: 'Plcbkl', SttbProtUser: 'SttbProtUser' };
