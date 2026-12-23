/**
 * Word's properties, each a code and a value ("sprms", [MS-DOC] 2.6): the code, the spec's name for it, a plain name,
 * and what its value says. The notes are cut down from the spec's descriptions
 * (https://learn.microsoft.com/openspecs/office_file_formats/ms-doc).
 */

/** A property's code: [term, name, note]. */
export const SPRMS: ReadonlyMap<number, [term: string, name: string, note: string]> = new Map(
    `
0800 sprmCFRMarkDel Deleted (revision)|Whether the text is formatted as deleted revision mark text, which is text that was deleted while revision marking was on.
0801 sprmCFRMarkIns Inserted (revision)|Whether the text is formatted as inserted revision mark text, which is text that was inserted while revision marking was on.
0802 sprmCFFldVanish Field result hidden|Whether the field text is hidden.
0806 sprmCFData Binary data|Whether the picture character in the text represents binary data.
080A sprmCFOle2 OLE object|Whether the character is a placeholder for an OLE object.
0811 sprmCFWebHidden Hidden on the web|Whether the text is hidden in Web Layout view of the document.
0818 sprmCFSpecVanish Style separator|This line break does not indicate a line break but serves as a style separator.
0835 sprmCFBold Bold|Whether the text is bold.
0836 sprmCFItalic Italic|Whether the text is italicized.
0837 sprmCFStrike Struck through|Whether the text is formatted with strikethrough.
0838 sprmCFOutline Outline|Whether only the outline contour of the characters in the text is rendered, with the inside of each character left empty.
0839 sprmCFShadow Shadow|Whether the text is formatted with a shadow.
083A sprmCFSmallCaps Small capitals|Whether lowercase letters are shown as smaller capitals.
083B sprmCFCaps Capitals|Whether the text characters are displayed as their capital letter equivalents.
083C sprmCFVanish Hidden|Whether the text is formatted as hidden.
0854 sprmCFImprint Imprinted|Whether the text is formatted with the imprint effect.
0855 sprmCFSpec Special character|Whether the current text has a meaning that differs or displays differently than the underlying character to which it is applied.
0856 sprmCFObj Embedded object|Whether the current text represents an embedded object.
0858 sprmCFEmboss Embossed|Whether the text is embossed.
085A sprmCFBiDi Right to left|Whether the text is formatted with right-to-left layout.
085C sprmCFBoldBi Bold, right to left|Whether the text is formatted bold when displayed right-to-left or determined to be complex script.
085D sprmCFItalicBi Italic, right to left|Whether the text is italicized when displayed right-to-left or determined to be complex script.
0868 sprmCFUsePgsuSettings Uses the document grid|Whether the text is to be displayed according to the document grid.
0875 sprmCFNoProof Not proofed|Whether the text is excluded from the proofing analysis.
0882 sprmCFComplexScripts Complex script|Whether complex script formatting (for example, see sprmCFBoldBi) is applied to the text regardless of the Unicode characters themselves.
2403 sprmPJc80 Justified (old)|Physical justification of the paragraph.
2405 sprmPFKeep Kept on one page|Whether an application should keep this paragraph on a single page.
2406 sprmPFKeepFollow Kept with the next|Whether an application should keep the end of this paragraph on the same page as the beginning of the next paragraph.
2407 sprmPFPageBreakBefore Page break before|Whether this paragraph has a page break before it.
240C sprmPFNoLineNumb No line numbers|Whether this paragraph is ignored when the application counts or displays line numbers.
2416 sprmPFInTable In a table|Whether this paragraph is in a table.
2417 sprmPFTtp Ends a table row|Whether the paragraph mark ends a table row.
2423 sprmPWr Wrap around a frame|How text is wrapped around a frame.
242A sprmPFNoAutoHyph Not hyphenated|Whether the paragraph isn’t hyphenated when the document is.
2430 sprmPFLocked Frame locked|Whether the anchor of the frame which contains this paragraph is locked to its current location.
2431 sprmPFWidowControl Widow control|Whether widow and orphan control is enabled for this paragraph.
2433 sprmPFKinsoku East Asian line breaks|Whether the paragraph follows East Asian rules for which characters may start or end a line.
2434 sprmPFWordWrap Breaks Latin words|A preference to break Latin text that exceeds text line limits by breaking a word across two lines (breaking on the character level).
2435 sprmPFOverflowPunct Punctuation may hang|A preference against allowing a punctuation character that follows a word at the end of a line to appear beyond the extent of that line of text.
2436 sprmPFTopLinePunct Punctuation squeezed|Whether punctuation at the start of a line is drawn closer to what follows.
2437 sprmPFAutoSpaceDE Space between Asian and Latin text|Whether space is automatically inserted between East Asian and Latin text.
2438 sprmPFAutoSpaceDN Space between Asian text and numbers|Whether space is automatically inserted between East Asian text and numbers.
2441 sprmPFBiDi Right to left|Whether the paragraph uses right-to-left layout.
2447 sprmPFUsePgsuSettings Uses the document grid|Whether the paragraph adheres to the vertical components of the document grid.
2448 sprmPFAdjustRight Right indent adjusted|Whether this paragraph is set to automatically adjust the right indent when a document grid for East Asian characters is defined.
244B sprmPFInnerTableCell In a nested table|Whether this paragraph is the final paragraph in a nested table cell.
244C sprmPFInnerTtp Ends a nested table row|Whether this paragraph is the final paragraph in a nested table row.
245A sprmPFOpenTch Table row open|Whether this table cell mark was being displayed when this file was last saved, even though it immediately follows a nested table.
245B sprmPFDyaBeforeAuto Space before set by Word|Whether the space displayed before this paragraph uses auto spacing.
245C sprmPFDyaAfterAuto Space after set by Word|Whether the space displayed after this paragraph uses auto spacing.
2461 sprmPJc Justified|Logical justification of the paragraph.
2462 sprmPFNoAllowOverlap Frame may not overlap|Whether the frame of this paragraph can overlap with other frames.
246D sprmPFContextualSpacing No space between like paragraphs|Whether contextual spacing is enabled for this paragraph.
2470 sprmPFMirrorIndents Indents mirrored|Whether the left and right indents that are set for this paragraph are interpreted as inside and outside margins for odd and even numbered pages.
2471 sprmPTtwo Wraps tightly|How text wraps around a text box when it’s set to wrap tightly.
2602 sprmPIncLvl List level change|How many list levels the paragraph moves by.
260A sprmPIlvl List level|List level of the paragraph.
261B sprmPPc Frame’s anchor|Anchor from which the frame position is calculated.
2640 sprmPOutLvl Outline level|Outline level of the paragraph.
2664 sprmPWall Kept for revisions|Whether the paragraph’s properties are kept as they were until its revisions are accepted or rejected.
2859 sprmCSfxText Text effect|A text effect to apply to the text.
286F sprmCIdctHint Font hint|Which language’s font, size, bold and italic to use for the text, when its characters don’t say.
2879 sprmCLbcCRJ Line break clear|This character is a special character representing a line break of the given type.
2A0C sprmCHighlight Highlight|Highlighting color of the text.
2A33 sprmCPlain Plain|The operand is an unsigned integer that must be 0 and must be ignored.
2A34 sprmCKcd Emphasis mark|Kind of emphasis to apply to the text.
2A3E sprmCKul Underline|Underlining style of the text.
2A42 sprmCIco Color (old)|Color of the text.
2A48 sprmCIss Superscript or subscript|Superscript or subscript for text.
2A53 sprmCFDStrike Double strikethrough|Whether the text is formatted with the double strikethrough effect.
2A83 sprmCWall Kept for revisions|Whether the text’s properties are kept as they were until its revisions are accepted or rejected.
2A86 sprmCNeedFontFixup Font fixup|Type of font substitution that is needed for the associated text.
2A90 sprmCFSdtVanish Hidden content control|Whether the text is hidden from display when the option to hide arbitrary XML delimiters is enabled.
3000 sprmScnsPgn Chapter heading style|The character between the chapter number and the page number.
3001 sprmSiHeadingPgn Chapter separator|Which heading level starts new chapters for the purposes of chapter numbering in page number fields.
3006 sprmSFProtected Protected|Whether the section is unprotected in case document editing is restricted to form fields only (see DopBase.fProtEnabled).
3009 sprmSBkc Section starts|What kind of section break terminates the section.
300A sprmSFTitlePage Title page differs|Whether the section has a different first page (a "title page").
300E sprmSNfcPgn Page number format|Numbering format used for page numbers.
3011 sprmSFPgnRestart Page numbers restart|Whether the section starts with a new page number.
3012 sprmSFEndnote Endnotes here|Whether endnotes are shown at the end of the section.
3013 sprmSLnc Line numbers restart|Line numbering mode to use in case line numbers are enabled (see sprmSNLnnMod).
3019 sprmSLBetween Lines between columns|Whether lines are drawn between columns of text.
301A sprmSVjc Vertical alignment|Vertical justification of the section.
303B sprmSFpc Footnotes go|Footnote positioning for the section.
303C sprmSRncFtn Footnote numbers restart|Whether and when footnote numbering is restarted.
303E sprmSRncEdn Endnote numbers restart|Whether and when endnote numbering is restarted.
3228 sprmSFBiDi Right to left|Whether the section reads right to left: line numbers on the right, columns filled from the right.
322A sprmSFRTLGutter Gutter on the right|Whether the gutter margin requires right-to-left layout.
3239 sprmSWall Kept for revisions|Whether the section’s properties are kept as they were until its revisions are accepted or rejected.
3403 sprmTFCantSplit90 Row not split (old)|Whether the row is kept on one page.
3404 sprmTTableHeader Header row|The current table row is a header row.
3465 sprmTFNoAllowOverlap Table may not overlap|Whether the table is allowed to overlap other tables.
3466 sprmTFCantSplit Row not split|Whether the row is kept on one page.
347C sprmTCellVertAlignStyle Cells’ vertical alignment|Vertical alignment of content within cells as defined by a Table style.
347D sprmTCellNoWrapStyle Cells don’t wrap|Whether content within cells MAY word wrap.
3488 sprmTCHorzBands Rows in bands|Number of rows in a horizontal band that is used for conditional formatting as defined by a Table style.
3489 sprmTCVertBands Columns in bands|Number of columns in a vertical band that is used for conditional formatting as defined by a Table style.
360D sprmTPc Table’s anchor|Origin that is used to calculate the table position when it is absolutely positioned.
3615 sprmTFAutofit Fits its contents|Whether the table column widths are to be automatically resized to best fit the contents of the whole table.
3619 sprmTFKeepFollow Kept with the next|Whether page breaks are avoided between the rows of this table, if possible.
3668 sprmTWall Kept for revisions|Whether the table’s properties are kept as they were until its revisions are accepted or rejected.
442B sprmPWHeightAbs Frame’s height|Height of the frame.
442C sprmPDcs Drop cap|Properties, if any, of the drop cap for this paragraph.
442D sprmPShd80 Shading (old)|Background shading for the paragraph.
4439 sprmPWAlignFont Font alignment|Vertical font alignment for East Asian languages.
443A sprmPFrameTextFlow Frame’s text flow|Direction of text flow in the frame.
4455 sprmPDxcRight Right indent, in characters|Logical right indent of the paragraph in hundredths of character units.
4456 sprmPDxcLeft Left indent, in characters|Logical left indent of the paragraph in hundredths of character units.
4457 sprmPDxcLeft1 First line, in characters|How far the first line is indented from the rest, in hundredths of a character.
4458 sprmPDylBefore Space before, in lines|Spacing before the paragraph, in 1/100 line units.
4459 sprmPDylAfter Space after, in lines|Spacing after the paragraph, in 1/100 line units.
4600 sprmPIstd Style|Istd of a paragraph style to apply.
460B sprmPIlfo List|A 16-bit signed integer value that is used to determine which list contains the paragraph.
4610 sprmPNest80 Nested (old)|Added to the left indent to make the paragraph’s indent.
465F sprmPNest Nested|Added to the left indent to make the paragraph’s indent.
4804 sprmCIbstRMark Revision’s author|A zero-based index into SttbfRMark.
4807 sprmCIdslRMark Revision’s time|Reason value of the inserted or modified revision mark text.
4845 sprmCHpsPos Raised or lowered|Vertical position, in half-points, of text relative to the normal position.
484B sprmCHpsKern Kerning|A font size threshold, in half-points, at or above which kerning is applied to the text.
484E sprmCHresi Hyphenation|Word-breaking behavior for the text.
4852 sprmCCharScale Width scale|Percentage by which to horizontally scale the text, thereby changing the shape of the characters.
485F sprmCLidBi Language, right to left|Language of the text when the text is displayed right-to-left or if the text is complex script.
4863 sprmCIbstRMarkDel Deletion’s author|A zero-based index into SttbfRMark.
4866 sprmCShd80 Shading (old)|Background shading for the text.
4867 sprmCIdslRMarkDel Deletion’s time|Reason why the text under revision was deleted.
486D sprmCRgLid0_80 Language (old)|Language of the text, except for East Asian languages.
486E sprmCRgLid1_80 East Asian language (old)|Language of the text if it is an East Asian language.
4873 sprmCRgLid0 Language|Language of the text, except for East Asian languages.
4874 sprmCRgLid1 East Asian language|Language of the text if it is an East Asian language.
4888 sprmCPbiGrf Bullet’s picture|Whether a picture is used as a bullet character when rendering the bullet.
4A30 sprmCIstd Character style|Istd of a character style to apply.
4A43 sprmCHps Size|Size of the text, except for text that meets the qualifications for sprmCHpsBi.
4A4F sprmCRgFtc0 Font|A 2-byte signed integer value that is an index into the font table (SttbfFfn).
4A50 sprmCRgFtc1 East Asian font|A 2-byte signed integer value that is an index into the font table (SttbfFfn).
4A51 sprmCRgFtc2 Other font|A 2-byte signed integer that is an index into the font table (SttbfFfn).
4A5E sprmCFtcBi Font, right to left|A 2-byte signed index into the font table (SttbfFfn).
4A60 sprmCIcoBi Color, right to left (old)|Color of text when displayed right-to-left or determined to be complex script.
4A61 sprmCHpsBi Size, right to left|Size of the text, for text that is displayed right-to-left or text that is a complex script.
5007 sprmSDmBinFirst First page’s paper tray|Paper source used by the printer for the first page of the section.
5008 sprmSDmBinOther Other pages’ paper tray|Paper source used by the printer for all pages in the section except the first.
500B sprmSCcolumns Columns|An unsigned 16-bit integer whose value is one less than the number of columns in this section.
5015 sprmSNLnnMod Line numbers every|Distance in the number of lines between line number labels.
501B sprmSLnnMin Line numbers start|An unsigned 16-bit integer whose value is one less than the starting value for line numbers.
501C sprmSPgnStart97 First page number (old)|Starting value for page numbers when the section has page number restart enabled (as specified by sprmSFPgnRestart).
5026 sprmSDmPaperReq Paper|Which paper to pick when several have the page’s size.
5032 sprmSClm Grid|Document grid mode that is in use for the section.
5033 sprmSTextFlow Text flow|Text flow of the section, as specified in [MS- ODRAW] section 2.4.5.
503F sprmSNFtn First footnote number|An offset to add to footnote numbers in this section.
5040 sprmSNfcFtnRef Footnote numbers’ format|Numbering format used for footnotes.
5041 sprmSNEdn First endnote number|An offset to add to endnote numbers in this section.
5042 sprmSNfcEdnRef Endnote numbers’ format|Numbering format used for endnotes.
522F sprmSPgbProp Page border|Page border properties.
5400 sprmTJc90 Alignment (old)|Physical justification of the table.
548A sprmTJc Alignment|Logical justification of the table.
560B sprmTFBiDi Right to left|Whether this table is right-to-left.
5622 sprmTDelete Cells deleted|A range of table cell definitions to delete from the table row.
5624 sprmTMerge Cells merged|A set of cells in the current table row that are to be merged.
5625 sprmTSplit Cells split|A set of cells in the current table row that are not to be merged.
563A sprmTIstd Table style|Istd value of a table style to apply.
5664 sprmTFBiDi90 Right to left (old)|Whether this table is right-to-left.
6412 sprmPDyaLine Line spacing|Spacing between lines in this paragraph.
6424 sprmPBrcTop80 Top border (old)|Top border of the paragraph.
6425 sprmPBrcLeft80 Left border (old)|Logical left border of the paragraph.
6426 sprmPBrcBottom80 Bottom border (old)|Bottom border of the paragraph.
6427 sprmPBrcRight80 Right border (old)|Logical right border of the paragraph.
6428 sprmPBrcBetween80 Border between (old)|Border between this paragraph and the next.
6465 sprmPIpgp HTML block|PGPInfo.ipgpSelf value of the PGPInfo data that is applied to this paragraph.
6467 sprmPRsid Revision save|An ID for the editing session that set the paragraph’s formatting.
646B sprmPTableProps Table’s properties|A location in the Data Stream.
6629 sprmPBrcBar80 Bar border (old)|Has no effect.
6646 sprmPHugePapx More paragraph properties|A location in the Data Stream.
6649 sprmPItap Table depth|Table depth of this paragraph.
664A sprmPDtap Depth change|An addition or subtraction to the existing table depth of this paragraph.
6805 sprmCDttmRMark Revision’s time|Date and time at which the text was inserted.
6815 sprmCRsidProp Formatting’s revision save|An ID for the editing session that set the text’s formatting.
6816 sprmCRsidText Text’s revision save|An ID for the editing session that typed the text.
6817 sprmCRsidRMDel Deletion’s revision save|An ID for the editing session that deleted the text, with revisions tracked.
6864 sprmCDttmRMarkDel Deletion’s time|Date and time at which the text was deleted.
6865 sprmCBrc80 Border (old)|Border of all four sides of the text.
6870 sprmCCv Color|Color of the text.
6877 sprmCCvUl Underline color|Color of the text underline.
6887 sprmCPbiIBullet Bullet picture|Which picture is used as a bullet character when rendering the bullet.
6A03 sprmCPicLocation Picture’s place|Either the position in the Data Stream of a picture or binary data or the name of an OLE object storage.
6A09 sprmCSymbol Symbol|A character from a symbol font: the font, and the character’s code.
6C02 sprmPicBrcTop80 Top border (old)|Top border of the inline picture.
6C03 sprmPicBrcLeft80 Left border (old)|Left border of the inline picture.
6C04 sprmPicBrcBottom80 Bottom border (old)|Bottom border of the inline picture.
6C05 sprmPicBrcRight80 Right border (old)|Right border of the inline picture.
702B sprmSBrcTop80 Top border (old)|Top page border.
702C sprmSBrcLeft80 Left border (old)|Left page border.
702D sprmSBrcBottom80 Bottom border (old)|Bottom page border.
7030 sprmSDxtCharSpace Character spacing|How far the document grid’s character pitch is from the Normal style’s font’s.
703A sprmSRsid Revision save|An ID for the editing session that set the section’s formatting.
7044 sprmSPgnStart First page number|Starting value for page numbers when the section has page number restart enabled (as specified by sprmSFPgnRestart).
740A sprmTTlp Table’s look|Table style options for this table.
7469 sprmTIpgp HTML block|PGPInfo.ipgpSelf value of the PGPInfo data to be applied to this table row.
7479 sprmTRsid Revision save|An ID for the editing session that set the table’s formatting.
7621 sprmTInsert Cells added|A range of new table cell definitions to insert into the table row.
7623 sprmTDxaCol Column widths|Width of a range of cells in this table.
7629 sprmTTextFlow Text flow|A set of cells in the current table row and the text flow model for each cell.
840E sprmPDxaRight80 Right indent (old)|Physical right indent of the paragraph, in twips.
840F sprmPDxaLeft80 Left indent (old)|Physical left indent of the paragraph, in twips.
8411 sprmPDxaLeft180 First line (old)|Logical left indent of the first line of the paragraph, in twips, relative to the rest of the paragraph.
8418 sprmPDxaAbs Frame’s left|Logical left horizontal position relative to the horizontal anchor of the frame.
8419 sprmPDyaAbs Frame’s top|Downward vertical position relative to the vertical anchor of the frame.
841A sprmPDxaWidth Frame’s width|Width of the frame.
842E sprmPDyaFromText Space above and below the frame|The least space between the frame and the text above and below it.
842F sprmPDxaFromText Space beside the frame|The least space between the frame and the text beside it.
845D sprmPDxaRight Right indent|Logical right indent of the paragraph, in twips.
845E sprmPDxaLeft Left indent|Logical left indent of the paragraph.
8460 sprmPDxaLeft1 First line|Logical left indent of the first line of the paragraph, in twips, relative to the rest of the paragraph.
8840 sprmCDxaSpace Letter spacing|Extra space, in twips, between a character and the one to its right.
900C sprmSDxaColumns Space between columns|Space between columns, in case columns are evenly spaced (as instructed by sprmSFEvenlySpaced).
9016 sprmSDxaLnn Line numbers’ distance|Distance between line numbers and the lines of text to which they apply.
9023 sprmSDyaTop Top margin|Height of the top margin, in twips.
9024 sprmSDyaBottom Bottom margin|Height of the bottom margin, in twips.
9031 sprmSDyaLinePitch Line pitch|The height of a line in the document grid, in twips.
9407 sprmTDyaRowHeight Row height|Height of the row.
940E sprmTDxaAbs Table’s left|Horizontal position of the table relative to the horizontal anchor of the table.
940F sprmTDyaAbs Table’s top|Downward vertical position relative to the vertical anchor of the table.
9410 sprmTDxaFromText Space beside the table|The least space between the table’s left edge and the text beside it.
9411 sprmTDyaFromText Space above and below the table|The least space between the table and the text below it.
941E sprmTDxaFromTextRight Space right of the table|The least space between the table’s right edge and the text beside it.
9601 sprmTDxaLeft Table’s left edge|Where the table starts, from the left margin, with the space in cells.
9602 sprmTDxaGapHalf Space in cells|Average width, in twips, between the left and right default cell margins for the first cell in the row.
A413 sprmPDyaBefore Space before|Size, in twips, of the spacing before this paragraph.
A414 sprmPDyaAfter Space after|Size, in twips, of the spacing after this paragraph.
B017 sprmSDyaHdrTop Header’s distance|Header distance, in twips, from the top edge of the page.
B018 sprmSDyaHdrBottom Footer’s distance|Footer distance, in twips, from the bottom edge of the page.
B01F sprmSXaPage Page width|Page width of the section in twips.
B020 sprmSYaPage Page height|Page height of the section, in twips.
B021 sprmSDxaLeft Left margin|Width, in twips, of the left margin.
B022 sprmSDxaRight Right margin|Width, in twips, of the right margin.
B025 sprmSDzaGutter Gutter|Size of the gutter margin, in twips.
C601 sprmPIstdPermute Styles renumbered|A potential change in the current paragraph style (istd).
C60D sprmPChgTabsPapx Tab stops in the style|Custom tab stops to be added or ignored.
C615 sprmPChgTabs Tab stops|Custom tab stops that are added or ignored.
C645 sprmPNumRM Numbering revision|A numbering revision mark for this paragraph.
C64D sprmPShd Shading|Background shading for the paragraph.
C64E sprmPBrcTop Top border|Top border of the paragraph.
C64F sprmPBrcLeft Left border|Logical left border of the paragraph.
C650 sprmPBrcBottom Bottom border|The paragraph’s bottom border. It’s hidden when the next paragraph has the same borders and indents.
C651 sprmPBrcRight Right border|Logical right border of the paragraph.
C652 sprmPBrcBetween Border between|Border between this paragraph and the next.
C653 sprmPBrcBar Bar border|Has no effect.
C666 sprmPCnf Conditional formatting|Conditional paragraph formatting for a specific condition of a table style.
C669 sprmPIstdListPermute List styles renumbered|Has no effect: Word ignores it.
C66C sprmPTIstdInfo Style information|Has no effect: Word ignores it.
C66F sprmPPropRMark Paragraph revision|Whether the paragraph has an associated property revision mark, as well as its author and the date and time.
C81A sprmCFMathPr Math properties|Justification of equations in the paragraph.
CA31 sprmCIstdPermute Styles renumbered|A potential application of a different character style (istd).
CA47 sprmCMajority Like the style|Which of the text’s properties go back to its paragraph style’s.
CA57 sprmCPropRMark90 Character revision (old)|Whether the character run has an associated property revision mark, as well as its author and date/time.
CA62 sprmCDispFldRMark Field revision|A revision in the result of a field.
CA71 sprmCShd Shading|Background shading for the text.
CA72 sprmCBrc Border|Border on all four sides of the text.
CA76 sprmCFitText Fit to width|A width, in twips, to which text is expanded or condensed to fit.
CA78 sprmCFELayout East Asian layout|Text layout information for East Asian languages.
CA85 sprmCCnf Conditional formatting|Conditional character formatting for a specific condition of a table style.
CA89 sprmCPropRMark Character revision|Whether the text has an associated property revision mark, as well as its author and the date and time.
CE08 sprmPicBrcTop Top border|Top border of the inline picture.
CE09 sprmPicBrcLeft Left border|Left border of the inline picture.
CE0A sprmPicBrcBottom Bottom border|Bottom border of the inline picture.
CE0B sprmPicBrcRight Right border|Right border of the inline picture.
D234 sprmSBrcTop Top border|Top page border.
D235 sprmSBrcLeft Left border|Left page border.
D236 sprmSBrcBottom Bottom border|Bottom page border.
D237 sprmSBrcRight Right border|Right page border.
D243 sprmSPropRMark Section revision|Whether the section has an associated property revision mark, as well as its author and date/time.
D47F sprmTCellBrcTopStyle Cells’ top borders|Top border for cells that are affected by a CNFOperand value.
D605 sprmTTableBorders80 Table borders (old)|Border information for the cells in a table row.
D608 sprmTDefTable Table’s cells|Number of columns in the table row, the width of each column, border attributes, and a variety of other settings.
D609 sprmTDefTableShd80 Cells’ shading (old)|Default shading applied to each cell in a row.
D60C sprmTDefTableShd3rd Shading, cells 45 and on|The shading of cells 45 to 63 of the row.
D612 sprmTDefTableShd Cells’ shading|Default shading for cells 1 – 22 in the row, or all cells in the row if the row contains fewer than 22 cells.
D613 sprmTTableBorders Table borders|Borders for this row unless modified by other Sprms applied to the cells.
D616 sprmTDefTableShd2nd Shading, cells 23 to 44|The shading of cells 23 to 44 of the row.
D61A sprmTBrcTopCv Top border’s color|Color of the top border for each cell in a table row.
D61B sprmTBrcLeftCv Left border’s color|Color of the logical left border for each cell in a table row.
D61C sprmTBrcBottomCv Bottom border’s color|Color of the bottom border for each cell in a table row.
D61D sprmTBrcRightCv Right border’s color|Color of the logical right border for each cell in a table row.
D620 sprmTSetBrc80 Cells’ borders (old)|Borders of a set of cells in the table row.
D62B sprmTVertMerge Cells merged down|A cell in the current row, and whether that cell is vertically merged with the cell above or below it.
D62C sprmTVertAlign Cells’ vertical alignment|A set of cells in the current table row and the vertical alignment of cell contents in each cell.
D62D sprmTSetShd Cells’ shading|A set of cells in a table row and the background shading for each cell.
D62E sprmTSetShdOdd Odd cells’ shading|A set of cells in a table row and the background shading for odd numbered cells in that set.
D62F sprmTSetBrc Cells’ borders|Border type of a set of cells in a table row.
D632 sprmTCellPadding Cells’ padding|Cell margin for one or more cell sides.
D633 sprmTCellSpacingDefault Space between cells|Cell spacing for each cell in the entire row.
D634 sprmTCellPaddingDefault Padding in cells|Cell margin for one or more cell sides for each cell in the entire row.
D635 sprmTCellWidth Cells’ width|Preferred width of one or more table cells.
D639 sprmTFCellNoWrap Cells don’t wrap|A set of cells in a table row and whether their contents wrap over multiple lines.
D63E sprmTCellPaddingStyle Cells’ padding in the style|Cell margin that is applied to one or more cell sides for each cell in the entire row defined by a Table style.
D642 sprmTCellFHideMark Cells’ marks hidden|Whether a row of empty cells takes no height, unless its borders or padding give it some.
D660 sprmTSetShdTable Table’s shading|Background shading for the entire table.
D662 sprmTCellBrcType Cells’ border kind|Border type for the first several consecutive cells in a table row.
D667 sprmTPropRMark Table revision|Whether the table row has an associated property revision mark, as well as its author and date/time.
D66A sprmTCnf Conditional formatting|Conditional table formatting for a specific condition of a table style.
D670 sprmTDefTableShdRaw Cells’ shading, as kept|Default shading for cells 1 to 22 in the row, or all cells in the row if the row contains fewer than 22 cells.
D671 sprmTDefTableShdRaw2nd Shading, cells 23 to 44, as kept|The shading of cells 23 to 44 of the row.
D672 sprmTDefTableShdRaw3rd Shading, cells 45 and on, as kept|The shading of cells 45 to 63 of the row.
D680 sprmTCellBrcBottomStyle Cells’ bottom borders|Bottom border for cells that are affected by a CNFOperand value.
D681 sprmTCellBrcLeftStyle Cells’ left borders|Logical left border for cells that are affected by a CNFOperand value.
D682 sprmTCellBrcRightStyle Cells’ right borders|Logical right border for cells that are affected by a CNFOperand value.
D683 sprmTCellBrcInsideHStyle Cells’ inside borders across|Border between a table row that is affected by a CNFOperand value and the following table row.
D684 sprmTCellBrcInsideVStyle Cells’ inside borders down|Border between cells of a table row that are affected by a CNFOperand.
D685 sprmTCellBrcTL2BRStyle Cells’ diagonal down|A line from each cell’s top left corner to its bottom right.
D686 sprmTCellBrcTR2BLStyle Cells’ diagonal up|A line from each cell’s top right corner to its bottom left.
D687 sprmTCellShdStyle Cells’ shading in the style|Background shading to be applied to an entire table defined by a Table style.
F203 sprmSDxaColWidth Column’s width|Width of a particular column, in case columns are not evenly spaced as specified by sprmSFEvenlySpaced.
F204 sprmSDxaColSpacing Space after the column|Spacing between two columns in case columns are not evenly spaced (as instructed by sprmSFEvenlySpaced).
F614 sprmTTableWidth Table’s width|Preferred total width of the table of which this row is a part.
F617 sprmTWidthBefore Space before the row|Preferred additional leading indent of the first cell of the row, relative to the leading edge of the table as a whole.
F618 sprmTWidthAfter Space after the row|Preferred trailing indent following the last cell of the row.
F636 sprmTFitText Cells fit their text|A set of cells in a table row and whether their contents are to be stretched or compressed to exactly fill their widths.
F661 sprmTWidthIndent Table’s indent|Preferred leading indent of the table where the row resides.
`
        .trim()
        .split('\n')
        .map((line) => {
            const [head, note] = line.split('|');
            const [code, term, ...name] = head.split(' ');
            return [parseInt(code, 16), [term, name.join(' '), note]];
        })
);
