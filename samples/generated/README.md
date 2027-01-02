# Generated samples

Small, valid files of formats .chimera reads, made from scratch by `src/testing/samples.ts` (no game files, so they're ours to commit). Each reads as its format with nothing to warn about; `src/testing/samples.test.ts` checks that, and that these files still match what the generator makes.

Don't edit them by hand: change the generator and run `npm run samples`.

The pictures are one 320 × 200 test card in 16 colors (bands, a checkerboard, a diagonal, a frame), so every compression can be checked against the same thing.

| File | What it is | Size |
| --- | --- | --- |
| `cps-none.cps` | CPS picture, uncompressed, with its palette | 64,778 bytes |
| `cps-lzw12.cps` | CPS picture, LZW with 12-bit codes | 5,409 bytes |
| `cps-lzw14.cps` | CPS picture, LZW with 14-bit codes | 6,181 bytes |
| `cps-rle.cps` | CPS picture, Westwood RLE | 39,138 bytes |
| `cps-lcw.cps` | CPS picture, LCW (as literal copies), using the game palette | 65,027 bytes |
| `cps-amiga.cps` | CPS picture as the Amiga stores it: five bit planes, a 32-color palette | 40,074 bytes |
| `cmp-type1.cmp` | CMP picture: 16 colors, RLE across the rows | 28,991 bytes |
| `cmp-type2.cmp` | CMP picture: 16 colors, RLE down each column | 28,677 bytes |
| `cmp-type3.cmp` | CMP picture: 256 colors, LZW with 12-bit codes | 4,636 bytes |
| `cmp-type4.cmp` | CMP picture: 256 colors, RLE | 38,363 bytes |
| `cmp-type6.cmp` | CMP picture: 256 colors, LZW with 14-bit codes | 5,408 bytes |
| `icn-dune2.icn` | Dune II map tiles: 8 tiles, two palettes (one with see-through edges) | 1,120 bytes |
| `icon-dune2.map` | Dune II ICON.MAP: the 26 groups the game reads, of icn-dune2.icn’s tiles | 236 bytes |
| `wsa-cnc.wsa` | WSA animation, the C&C header: a square moving across | 2,158 bytes |
| `wsa-dune2-100.wsa` | WSA animation, Dune II 1.00’s header | 2,152 bytes |
| `wsa-dune2-107.wsa` | WSA animation, Dune II 1.07’s header | 2,154 bytes |
| `voc-pcm8.voc` | VOC sound: an 8-bit tone, a silence, a text block | 1,160 bytes |
| `voc-adpcm4.voc` | VOC sound: Creative 4-bit ADPCM | 98 bytes |
| `aud-pcm8.aud` | AUD sound: plain 8-bit PCM in two chunks | 1,052 bytes |
| `aud-ima.aud` | AUD sound: IMA ADPCM, 16-bit out | 84 bytes |
| `wav-pcm8.wav` | WAV sound: 8-bit PCM | 1,144 bytes |
| `fnt-ra2-map.fnt` | RA2 map editor font (FoNt), the letters of CHIMERA | 256 bytes |
| `fnt-nox.fnt` | Nox font (tNoF), the letters of CHIMERA | 244 bytes |
| `icon.ico` | Windows icon at three sizes: 16 × 16 in 16 colors, 32 × 32 with its own transparency, and 48 × 48 as a PNG | 11,642 bytes |
| `cursor.cur` | Windows cursor: a 32 × 32 arrow in 2 colors, its hot spot at the tip | 326 bytes |
| `cursor.ani` | Animated cursor: two frames (an arrow, a fading disc) in three steps of their own times and order, with a title | 4,782 bytes |
| `video.avi` | AVI video: Microsoft RLE frames, one drawn over the last, a palette change, an empty frame, 8-bit sound, an index | 8,622 bytes |
| `silence.ogg` | Ogg with Vorbis sound: half a second of silence in short and long blocks, with the smallest setup that has a bit of everything | 317 bytes |
| `tone.ogg` | Ogg with FLAC sound: half a second of 440 Hz in two uncompressed frames, with tags that run over two pages | 4,639 bytes |
| `bitmap-rle8.bmp` | Windows bitmap, run-length compressed (RLE8): the test card in runs and stretches of colors as they are | 10,098 bytes |
| `bitmap-rle4.bmp` | Windows bitmap, run-length compressed (RLE4): the test card, two colors to a byte | 9,136 bytes |
| `word6.doc` | Word 6.0 document in a compound file: its text in one stretch, a field, summary information, an embedded object’s storage | 7,680 bytes |
| `objects.doc` | Word 6.0 document with objects: a Paintbrush bitmap from before OLE 2, a text file packaged in an icon with its picture, and a link to cells of a workbook | 12,288 bytes |
| `word97.doc` | Word 97 document in a compound file: its text in two pieces, one in code page 1252 and one in UTF-16, the first bold in Arial | 7,168 bytes |
| `workbook.xls` | Excel 97 workbook in a compound file: a font, a date format, cell formats, shared strings (two in UTF-16), a sheet with text, numbers, a date, TRUE, an error and a formula | 3,072 bytes |
| `formulas.xls` | Excel 97 workbook with formulas: one that three cells share, an array formula, one that gives text, a list of values, a name, and a cell of another sheet | 3,584 bytes |
| `macros.doc` | Word 97 document with a VBA macro project: its dir stream and two modules’ source compressed, one only the attributes Office writes, one with code | 9,216 bytes |
| `presentation.ppt` | PowerPoint 97 presentation saved twice: two slides, notes, a comment, a link, a picture, an embedded workbook and a macro project | 13,312 bytes |
| `message.msg` | Outlook message: its properties in UTF-16, a recipient, a text file attached, the body as text and as RTF compressed with LZFu | 6,144 bytes |
| `winmail.dat` | TNEF stream: the sender, subject, date and a recipient as attributes, the properties with RTF compressed with LZFu and two named ones, a text file and a message attached | 1,988 bytes |
| `document.rtf` | RTF document: fonts, colors, formatting, Unicode, a Symbol bullet, a table, a PNG picture, a link, a Paintbrush object | 5,420 bytes |
| `video.flv` | Flash Video: onMetaData with an index of its key frames, three Screen Video frames (key, one block changed, key), 16-bit PCM sound | 25,234 bytes |
| `movie.swf` | Flash movie in ActionScript 3: shapes (a gradient, a curve, a bitmap fill), a font with kerning and alignment zones, a text and a text field, a sound, a morph shape, a sprite, a button with a filter, a class in ABC, objects placed with filters | 1,251 bytes |
| `movie-as2.swf` | Flash movie in ActionScript 2: a DefineFont font and its info, a text, a button with an action and a sound, a sprite and its init actions, streaming sound, clip actions, actions with a constant pool | 779 bytes |
| `save-as2.sol` | Flash shared object from ActionScript 2, in AMF0: every type, a typed object, a sparse array, a dated time zone, an object referring to itself | 271 bytes |
| `save-as3.sol` | Flash shared object from ActionScript 3, in AMF3: every type, a class described once and used again, strings and objects by reference, vectors, a dictionary, a byte array | 398 bytes |
| `cabinet.cab` | Microsoft cabinet: a folder stored, a folder in MSZIP whose second block reaches back into the first, checksums | 482 bytes |
| `cabinet-lzx.cab` | Microsoft cabinet in LZX: verbatim, aligned offset and uncompressed blocks, CALLs translated, repeats across blocks | 796 bytes |
| `cabinet-quantum.cab` | Microsoft cabinet in Quantum: every kind of repeat, its models put in order, repeats across blocks | 833 bytes |
| `cabinet-signed.cab` | Microsoft cabinet, signed: the same files, an Authenticode signature after it that its header points to | 1,330 bytes |
| `certificate-v1.cer` | X.509 certificate, version 1: no version written, no extensions, as the first roots were | 357 bytes |
| `certificates.spc` | A bag of certificates: PKCS #7 signed data alone with two certificates and no signer, as Internet Explorer 3 keeps one | 772 bytes |
| `archive.meg` | Petroglyph MEG archive, version 3 (as the Remastered Collection’s): three of these, records sorted by the CRC-32 of each name | 3,206 bytes |
| `archive-encrypted.meg` | Petroglyph MEG archive, version 3, encrypted as Grey Goo’s are (AES-128, its key): the same three files | 3,262 bytes |
| `sprite.zip` | A sprite as the C&C Remastered Collection keeps one: three cropped TGA frames of a growing disc, each with a .meta placing it in the 32 × 24 frame | 2,817 bytes |
| `texture-dxt1.dds` | DDS texture, DXT1 (BC1): the test card at 64 × 64, with every mipmap level down to 1 × 1 | 2,872 bytes |
| `texture-dxt5.dds` | DDS texture, DXT5 (BC3): the test card fading in from left to right, with its mipmaps | 5,616 bytes |
| `texture-bgra.dds` | DDS texture, uncompressed 32-bit BGRA by its masks: the test card fading out downward, with its mipmaps | 21,972 bytes |
| `picture.tga` | TGA picture: the test card, 24-bit, uncompressed, rows from the bottom, an image ID | 9,241 bytes |
| `picture-rle.tga` | TGA 2.0 picture: the test card with a checkered alpha, 32-bit, run-length encoded, rows from the top, with an extension area, a postage stamp and the footer | 13,652 bytes |
| `picture-16.pcx` | PCX picture: 16 colors in 4 planes of a bit each, as an EGA program kept them, its colors in the header | 1,238 bytes |
| `picture-256.pcx` | PCX picture: 256 colors, its palette at the end | 3,577 bytes |
| `font-dune2000.fnt` | Dune 2000 font: the letters of CHIMERA at their own codes, the leftover addresses as zeros | 3,325 bytes |
| `graphics-dune2000.r8` | Dune 2000 graphics: frames with their own palette, the last one’s, 16-bit colors and the game’s palette | 718 bytes |
| `map-dune2000.map` | Dune 2000 map: 4 × 3 cells with spice, a start, a bloom, a building, units and a special number that places nothing | 52 bytes |
| `graphics-dune2000-placed.r8` | Dune 2000 graphics with positions on the screen before every third entry, as the sidebar’s labeled parts (UI_ENG.R8) have: two buttons of three frames, the second at (0, 0) | 250 bytes |
| `font-map-dune2000.bin` | Dune 2000 character map (FONT.BIN): ASCII as itself, é and É moved, the rest the space | 256 bytes |
| `word-filter-dune2000.cfg` | Dune 2000 word filter (NL.CFG), of harmless words, each byte raised by 10 | 37 bytes |
| `sound-dune2000.rs` | Dune 2000 SOUND.RS: two WAV files | 628 bytes |
| `tileatr-dune2000.bin` | Dune 2000 tile attributes: crossing, building and ground varying with the tile, one hint | 6,400 bytes |
| `tiledata-dune2000.bin` | Dune 2000 TILEDATA.BIN: a wall, light infantry, a sandworm and a misc object | 4,000 bytes |
| `speed-dune2000.bin` | Dune 2000 SPEED.BIN: 8 grounds slowing infantry, tracked and wheeled units, not aircraft | 384 bytes |
| `armour-dune2000.bin` | Dune 2000 ARMOUR.BIN: 2 warheads against 2 armor types | 2,702 bytes |
| `templates-dune2000.bin` | Dune 2000 Templates.bin: two units, two buildings, a weapon and an explosion | 133,140 bytes |
| `mission-dune2000.mis` | Dune 2000 mission: Atreides against Harkonnen, and a message after 100 ticks | 68,066 bytes |
| `vars.bin` | Dune 2000 VARS.BIN: spice worth 100 a load | 80 bytes |
| `techpos.bin` | Dune 2000 TECHPOS.BIN: one unit to start with | 500 bytes |
| `colours.bin` | Dune 2000 COLOURS.BIN: 16 shades for each house | 256 bytes |
| `builexp-dune2000.bin` | Dune 2000 BUILEXP.BIN: building 0 smokes and burns from two places | 3,300 bytes |
| `circles-dune2000.bin` | Dune 2000 CIRCLES.BIN: sight circles of radius 0 to 7 | 680 bytes |
| `shading-dune2000.res` | Dune 2000 PALETTE.RES’s layout: three tables, the first changing nothing | 768 bytes |
| `font-palette-dune2000.fpl` | Dune 2000 FONTCOL.FPL: see-through, black, then reds | 1,024 bytes |
| `colors-dune2000.uib` | Dune 2000 COLOURS.UIB: three named colors | 45 bytes |
| `menus-dune2000.uib` | Dune 2000 MENUS.UIB: two menus and their layouts | 64 bytes |
| `campaign-dune2000.uib` | Dune 2000 CAMPAIGN.UIB: the Atreides’ first mission, a1v1 or a1v2 | 7,800 bytes |
| `file.txt.gz` | gzip: a short text, its name and time kept, one back-reference | 41 bytes |
| `shortcut.lnk` | Windows shortcut: Notepad opening readme.txt, with the ID list, link info, strings, a tracker block, a known folder and an app’s ID | 824 bytes |
| `shortcut-95.lnk` | Windows shortcut as Windows 95 makes one: 8-bit strings, and nothing after them | 352 bytes |
| `disc.iso` | ISO 9660 disc image: Joliet names, a folder, two files, and an El Torito boot image | 65,536 bytes |
| `disc-rockridge.iso` | ISO 9660 disc image with Rock Ridge: Unix names, modes and dates, a symbolic link, and a file with extended attributes | 51,200 bytes |
| `disc-xa.iso` | Disc image (ISO 9660) with CD-ROM XA’s attributes, as a PlayStation disc has: a folder and a text file | 51,200 bytes |
| `disc-raw.bin` | Raw CD image (2,352 bytes per sector): the CD-ROM XA disc above in mode 2, then a tenth of a second of audio | 77,616 bytes |
| `disc-raw.cue` | Cue sheet for the raw CD image above: its data track, then its audio after a gap | 256 bytes |
| `generals.big` | EA BIG archive, as Generals’ (BIGF): an INI and a string file, the tool’s “L231” mark | 255 bytes |
| `redalert3.big` | EA BIG archive, as Red Alert 3’s (BIG4): an INI packed with RefPack, files at multiples of 64 | 158 bytes |
| `refpack-packed.ini` | An INI packed with RefPack (10 FB), under its own name, as Red Alert 3 keeps them | 94 bytes |
| `ear-packed.ini` | An INI packed with RefPack in Generals’ “EAR” wrapping, as Generals keeps its maps | 102 bytes |
| `font-eob.fnt` | Westwood font v2 (Eye of the Beholder): 6 × 7, E, O and B drawn, the rest sharing a blank | 288 bytes |
| `level1-eob.maz` | Eye of the Beholder maze: a corridor, a door, stairs down and a lever | 4,102 bytes |
| `tiles-eob.vcn` | Eye of the Beholder wall tiles: bricks and a floor, unpacked | 162 bytes |
| `tiles-eob.vmp` | Eye of the Beholder view: one kind of wall, of bricks | 1,524 bytes |
| `brick-eob.dat` | Eye of the Beholder decorations: a mirrored lever, then a plaque | 132 bytes |
| `item.dat` | Eye of the Beholder ITEM.DAT: a sword, a potion and a key in a niche | 256 bytes |
| `itemtype.dat` | Eye of the Beholder ITEMTYPE.DAT: an axe, a potion and a ring | 50 bytes |
| `level1-eob.inf` | Eye of the Beholder level, unpacked: two monsters, a lever, a message, two cells that run the script | 568 bytes |
| `levels.tmp` | Eye of the Beholder LEVELS.TMP: level 1 with its door opened, the rest not visited | 24,480 bytes |
| `eobdata.sav` | Eye of the Beholder saved game: two characters on level 1, its door opened | 33,101 bytes |
| `strings-dune2000.uib` | Dune 2000 string table: a few texts, a map’s name, and a key used twice as the credits use theirs | 149 bytes |
| `layout-dune2000.uil` | Dune 2000 screen layout: a group box, and a text box naming a text in TEXT.UIB | 198 bytes |
| `palette-jasc.pal` | JASC palette (Paint Shop Pro): the EGA colors, then a gray ramp | 2,997 bytes |
| `font.cff` | CFF font on its own, as a PDF embeds one (Type1C): two glyphs, .notdef and a square named A | 134 bytes |
| `font.pfb` | Type 1 font in a PC’s segments (.pfb): seven glyphs, one with a flex, one that changes its hints, an accented one | 2,303 bytes |
| `font.pfa` | The same Type 1 font with its encrypted part in hexadecimal (.pfa) | 3,269 bytes |
| `font.t1` | The same Type 1 font as it is, its encrypted part in binary (.t1) | 2,283 bytes |
| `font.afm` | The Type 1 font’s metrics (AFM): widths, bounds, two kerning pairs, a track, an accented letter | 891 bytes |
| `table.csv` | Table separated by commas: headings, numbers, and values in quotes with a comma, a quote and a line break in them | 138 bytes |
| `table.tsv` | A table separated by tabs, as Excel writes “Unicode text”: UTF-16 | 100 bytes |
| `font.pfm` | The Type 1 font’s metrics as Windows has them (PFM): a width for each code, two kerning pairs, a track | 709 bytes |
| `document.md` | Markdown document: headings, lists, a task list, a quote, a notice, code, a table, links, HTML, a footnote, a comment that doesn’t show | 852 bytes |
| `font.ttf` | TrueType font: a square, a curved diamond and a composite of the two; format 4 and 12 cmaps, post names, a kerning pair, a liga ligature | 1,088 bytes |
| `font.otf` | OpenType font with CFF outlines: the CFF sample with head, hhea, maxp, OS/2, name, post, cmap and hmtx around it | 808 bytes |
| `document.pdf` | PDF 1.7: two pages of text in Helvetica, compressed; a bookmark for each, a link, a text file attached with its MD5; a cross-reference table | 2,492 bytes |
| `drawing.pdf` | PDF 1.7 with pages to draw: shadings, a tiling pattern, see-through and multiplied shapes, a picture with a soft mask, a stencil, an embedded CFF font and a Type 3 one; a turned, cropped page with annotations and a hidden layer | 6,537 bytes |
| `document-objstm.pdf` | PDF 1.5: the same two pages, most objects packed in an object stream, found through a cross-reference stream with a PNG predictor | 1,344 bytes |
| `encrypted-rc4.pdf` | PDF encrypted with RC4, 128-bit (revision 3), its user password empty and the owner’s “owner”: it opens without asking | 1,515 bytes |
| `encrypted-aes256.pdf` | PDF encrypted with AES-256 (revision 6), its user password empty and the owner’s “owner” | 2,052 bytes |
| `locked-aes128.pdf` | PDF encrypted with AES-128 (revision 4), which asks for its password: “chimera” (the user’s) or “owner” (the owner’s) | 1,792 bytes |
| `locked-aes256.pdf` | PDF encrypted with AES-256 (revision 6), its catalog and pages in an encrypted object stream; it asks for its password: “chimera” (the user’s) or “owner” (the owner’s) | 1,985 bytes |
| `updated.pdf` | PDF with an incremental update: the first page’s text changed, in a revision appended after the first | 1,581 bytes |
| `archive.zip` | ZIP archive: stored, Deflate and DCL-imploded files, a folder, a name in UTF-8, sizes in a descriptor, a comment | 879 bytes |
| `archive-zip64.zip` | ZIP archive with ZIP64’s end record, locator, and header offsets in ZIP64 extra fields | 1,005 bytes |
| `archive-extras.zip` | ZIP archive with extra fields: Unix times and owners, Windows times, a name in UTF-8, Android’s alignment; and a symbolic link | 736 bytes |
| `archive-locked.zip` | ZIP archive of files encrypted with a password, “chimera”: with PKWARE’s old cipher, and with WinZip’s AES, 128- and 256-bit | 886 bytes |
| `document.docx` | Word document: styles, a two-level list, a table with merged cells, a picture, a link, a footnote, a header, a comment, a tracked change, hidden text | 24,247 bytes |
| `macros.docm` | Word document with macros, and a template, a DDE field and an object that reach outside it (to addresses that lead nowhere) | 8,748 bytes |
| `workbook.xlsx` | Excel workbook: text, dates, money, a formula shared by three cells, one with no result saved, a name, a link, a comment, a picture, a hidden sheet and a hidden column | 22,349 bytes |
| `macros.xlsm` | Excel workbook with a hidden sheet of Excel 4.0 macros that shows a message on opening, and a formula that asks another program for data (one that doesn’t exist) | 5,499 bytes |
| `presentation.pptx` | PowerPoint presentation: text in lists, shapes and a group of them, a table, a picture cut round and turned, a link, a jump, notes, a comment, sections and a hidden slide | 39,100 bytes |
| `charts.pptx` | PowerPoint presentation with charts: columns with a line on an axis of its own, a pie, points with a trend, and a waterfall (Office 2016 on) | 27,268 bytes |
| `binary.xlsb` | Excel binary workbook: the same orders as workbook.xlsx, kept as records rather than XML, with its formulas, a name, a link, a comment and a hidden sheet | 5,943 bytes |
| `locked.docx` | Word document encrypted with a password, “chimera”, the way Office 2010 and later do it (agile encryption) | 7,680 bytes |
| `locked.doc` | Word 97 document encrypted with a password, “chimera”, the way Office 97 and 2000 do it (RC4 with a 40-bit key) | 7,168 bytes |
| `locked.xls` | Excel 97 workbook obfuscated with a password, “chimera”, the oldest way (XOR) | 3,072 bytes |
| `locked.ppt` | PowerPoint 97 presentation encrypted with a password, “chimera”, the way Office 2002 and 2003 do it (RC4 by the Windows CryptoAPI), its title and author too | 13,824 bytes |
| `velvet.xls` | Excel 97 workbook encrypted with the password built into Excel, as Excel itself does when a workbook is protected against changes: it opens without asking | 3,072 bytes |
| `velvet.xlsx` | Excel workbook encrypted with the password built into Excel, the way Office 2007 does it (standard encryption): it opens without asking | 26,624 bytes |
| `charts.xlsx` | Excel workbook with a chart that has no copy of its values, only the cells they’re in | 7,945 bytes |
| `hover.ppsx` | PowerPoint show that starts a program (Notepad) when the mouse passes over its text | 12,121 bytes |
| `drawing.shg` | Windows Help picture: a metafile, with a hotspot that opens a popup | 728 bytes |
| `help.hlp` | Windows Help file (Windows 3.1): two topics, one with a table in its non-scrolling band, two fonts, phrase-compressed and LZ77, indexes, a window, a picture with a hotspot | 5,147 bytes |
| `patch.rtp` | RTPatch patch, laid out as Counterstrike’s: a file added, one deleted, and one changed by a program using every operation | 355 bytes |
| `help-30.hlp` | Windows Help file (Windows 3.0): two topics, a popup and a jump by a topic’s number, a phrase table, a picture, nothing packed | 3,866 bytes |
| `help-hall.hlp` | Windows Help file (Windows 95): the same, its phrases Hall-compressed | 5,175 bytes |
| `icons.icl` | Windows 3 icon library: a 16-bit module with no code, holding one 16 × 16 icon | 528 bytes |
| `music.mid` | Standard MIDI file, two tracks: a tempo change halfway, a named melody written with running status | 90 bytes |
| `music.xmi` | XMIDI music, two sequences: a phrase with an instrument from the bank, and a chord with a branch point | 148 bytes |
| `team.emc` | Dune II script for the computer’s teams, in the game’s own style: a subroutine, a loop, a call to it | 68 bytes |
| `credits.eng` | Dune II credits, as 1.07’s: a title, a role and its names, a centered line, the small print | 98 bytes |
| `mentat.eng` | Dune II mentat encyclopedia: a briefing topic and a structure, its text compressed as the game does | 224 bytes |
| `music.adl` | Westwood AdLib music, as Dune II’s: a conductor starting two voices, one looping as Westwood’s tools do | 1,177 bytes |
| `alfx.drv` | Westwood sound driver, laid out as Dune II’s ALFX.DRV: 18 functions, an AdLib player’s three music commands, every routine a bare return | 117 bytes |
| `driver.adv` | Miles AIL 2 sound driver: the tables of a Sound Blaster digital driver, each function a bare RETF | 150 bytes |
| `signature.p7s` | Authenticode signature (PKCS #7): a program’s hash, a code-signing certificate, the signer’s attributes | 824 bytes |
| `certificate.cer` | Certificate (X.509 version 3) for code signing, with a 1,024-bit RSA key | 387 bytes |
| `program-le.exe` | A Linear Executable (LE) as Watcom lays one out: two objects, an exported entry point, two fixups, an import | 4,496 bytes |
| `kernel.pbj` | Pixel Bender kernel: reads a picture and multiplies its colors by a brightness | 136 bytes |
| `program-dos4gw.exe` | A 32-bit DOS program as DOS/4GW binds one: its loader, a DOS/16M module (VMM.EXP), then the program (LE) it runs | 4,743 bytes |
| `program.exe` | DOS program linked as Borland’s TLINK does with overlays: relocations, the segment table, one overlay with a fixup | 262 bytes |
| `program-pe.exe` | Windows program (PE, 32-bit) that does nothing: an import, an export, debug info naming a PDB, an icon and version information | 3,072 bytes |
| `program-pe64.exe` | The same program, 64-bit (PE32+), with a Rich header as Microsoft’s linker leaves | 4,096 bytes |
| `program-locknote.exe` | Windows program with a note kept in it as Steganos LockNote 2 keeps one, encrypted with a password, “chimera” (it isn’t LockNote, and does nothing) | 2,560 bytes |
| `program-arm64.exe` | The same program for ARM64, with unwind information both packed and in full | 4,608 bytes |
| `resources.res` | Resource file (.res) as a resource compiler writes one: an icon, a string, and a dialog that shows the icon | 684 bytes |
| `version-info.bin` | Version information saved from a Windows program: version 1.0.0.0, five strings in English (US) | 524 bytes |
| `program.pif` | Windows program information file: runs CHIMERA.EXE /SAMPLE, with a hot key, and settings for Windows 3 and 95 | 995 bytes |
| `strings-dune2.eng` | Dune II string table, compressed as the game does | 291 bytes |
| `strings-dos.ger` | C&C-style string table, plain, with accented letters in DOS characters | 42 bytes |
| `record.bin` | TD recorded game: a power plant built and placed, an infantryman sent across | 222 bytes |
| `map-td.bin` | TD map terrain: clear around the edges, a road with a bend and a ford, rough ground, boulders | 8,192 bytes |
| `movie.vqp` | RA’s table for showing a movie at twice its width: the color between each two, from the same palette as sides.pal | 32,900 bytes |
| `sides.pal` | TD palette blending table, made from the EGA colors and a gray ramp as the game makes them | 65,536 bytes |
| `hmidrv.386` | HMI SOS sound driver library: two Sound Blaster drivers, for each DOS extender | 268 bytes |
| `palette.pal` | VGA palette: the 16 EGA colors, then a gray ramp | 768 bytes |
| `dune.cfg` | Dune II settings: MT-32 music, AdLib effects, Sound Blaster Pro voices, in German | 10 bytes |
| `options.cfg` | Dune II game options, the game’s defaults | 10 bytes |
| `grayrmap.tbl` | Dune II-style gray remap for palette.pal: each EGA color to the gray of its brightness | 256 bytes |
| `bmp-8.bmp` | Windows bitmap: 256 colors, bottom row first, padded at the end as Paint pads them | 1,440 bytes |
| `bmp-4.bmp` | Windows bitmap: 16 colors, two pixels a byte | 318 bytes |
| `drawing.wmf` | Windows metafile, placeable: shapes, a hatched roof, a bitmap and text on its side | 688 bytes |
| `drawing.emf` | Enhanced metafile: a gradient, bars, a curve drawn as a path, spaced text and a comment | 912 bytes |
| `drawing-plus.emf` | Enhanced metafile drawn by EMF+ alone: see-through circles, a gradient, text in a box, and a WMF inside it | 1,392 bytes |
| `bmp-24.bmp` | Windows bitmap: 24-bit, top row first (a negative height) | 1,054 bytes |
| `png-rgb.png` | PNG picture: RGB, a color wheel of sorts | 12,420 bytes |
| `png-palette.png` | PNG picture: the test card in 16 colors, 4-bit, interlaced, every row filter, with transparency, color chunks, a histogram, a date and text three ways | 1,866 bytes |
| `pak-v1.pak` | Westwood PAK, version 1 (Eye of the Beholder), holding three of these | 66,752 bytes |
| `pak-v2.pak` | Westwood PAK, version 2 (Dune II), holding three of these | 66,752 bytes |
| `pak-v3.pak` | Westwood PAK, version 3 (Kyrandia 2 and 3), holding three of these | 66,757 bytes |
| `installshield.z` | InstallShield 3 archive: two directories, two files imploded and one stored, three of these | 2,504 bytes |
| `mp3-id3v24.mp3` | MPEG-1 layer III: an ID3v2.4 tag with a footer, then two silent 417-byte frames at 128 kbit/s and 44,100 Hz | 874 bytes |
| `picture.jp2` | JPEG 2000: 96 × 60 in sRGB, lossless (5/3 wavelet, color mixing), three sizes, 300 points per inch, and a note in XML | 4,783 bytes |
| `picture.j2k` | JPEG 2000 codestream alone: 64 × 40, a gradient from black to white, lossless, two sizes | 740 bytes |
| `picture.jph` | High-throughput JPEG 2000 (HTJ2K): 64 × 48 in sRGB, lossless, three sizes | 3,698 bytes |
| `page.jb2` | JBIG2: a page of 96 × 40, its letters from a dictionary of four symbols, and a drawing coded pixel by pixel | 337 bytes |
| `installshield.ins` | InstallShield 3 script: two system strings and two of its own, a number, a structure, a function of its own and one in a DLL, four bytes of code | 198 bytes |
| `installshield.ex_` | InstallShield 3 setup files: two of these, imploded, each with the second name setup unpacks it as | 1,456 bytes |
| `installshield.pkg` | InstallShield 3 package list: the files of installshield.z, in its two groups, at their unpacked sizes | 118 bytes |
