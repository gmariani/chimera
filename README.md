# .chimera

A universal file inspector that runs in the browser. Open a file to see how it's put together: every field, what it means, and the bytes behind it, in a structure tree linked to a hex view (in the spirit of 010 Editor templates). Archives open up so you can look inside each file they hold, preview it, and pull any of it out. Nothing is uploaded.

Chimera is licensed under the GNU GPL, version 3. The code taken from other projects, under their own notices, and the specifications and programs the rest was written from are listed in [SOURCES.md](SOURCES.md).

## Todo
- .t1 font
- .afm font
- .sol shared objects
- .flv Flash Video
- swf preview with ruffle
- test dune 2
- test dune 2k
- Cabinets: Quantum and LZX folders (DirectX's redistributables are LZX)
- Type libraries (TYPELIB resources, .tlb): their MSFT (Win32) and SLTG (Win16, Win32s) contents
- Compound files: Excel's and PowerPoint's contents, Word's formatting, and what TS's and RA2's saved games hold (their CONTENTS stream)
- RTF (Counterstrike's README.DOC is RTF under .doc)
- RTPatch: compressed files and programs (its adaptive Huffman and LZSS), and the later layout (3.00 on: Battlefield 2's)
- PDF: draw pages; text in composite fonts that have no ToUnicode map (Adobe's CJK character collections); passwords other than the empty one
- Programs Chimera doesn't read yet:
  - W3 / W4 (Windows 3.x / 95 driver bundles: WIN386.EXE, VMM32.VXD)
  - Phar Lap's 386|DOS-Extender (MP, P2, P3)
  - DJGPP's COFF after a DOS stub
  - .COM (DOS, no header)
  - ELF (Linux, Unix)
  - Mach-O (macOS)

## Formats

| Format | Read | Preview | Extract |
| --- | --- | --- | --- |
| Westwood MIX (TD, RA, TS, RA2, and RA2's .mmx/.yro maps), plain or Blowfish-encrypted | full structure, names from hashes (XCC's name database, the better of two when XCC left both); the checksum checked; files stored twice, files that overlap, an unsorted index and bytes no entry covers called out | — | single files, all as ZIP, nested MIX |
| Westwood PAK archives (versions 1–3: Eye of the Beholder, Dune II, the Legend of Kyrandia, Lands of Lore) | header, every entry and end marker; duplicates and hidden data called out | — | single files, all as ZIP |
| InstallShield 3 archives (.z, _SETUP.LIB: Windows installers of 1994–97, as Counterstrike's Windows themes and Westwood Chat; PKWARE implode) | header, every directory and file entry, each file's data; sizes and counts that disagree, data that overlaps or nothing points to, names that climb out of their folder called out | — | single files, unpacked, all as ZIP |
| InstallShield 3 setup files (_INST32I.EX_, _INST16.EX_: the setup engine and its helpers; PKWARE implode) | header, every entry with both names, each file's data; data outside the file, overlapping or nothing points to, names that climb out of their folder called out | — | single files, unpacked, all as ZIP |
| InstallShield scripts (SETUP.INS, versions 3 and 5: what the setup engine runs) | header and its checksum, every table: string and number variables, structures, the script's own functions and those it calls in DLLs; the code marked but not decompiled; a checksum that doesn't match, a missing compiler version, types and kinds not known called out | table of DLL imports, functions, structures and system variables | — |
| InstallShield 3 package lists (SETUP.PKG: which files each of an install's archives holds, in which group) | header, every block, group and file, each disk's archives and the files copied as they are; checked against the archives when they're open too (pieces of a set across disks as well): files one has and the other doesn't, in another directory or of another size, called out, as are blocks and archives that don't match up | table of files by archive | — |
| EA BIG archives (BIGF: Command & Conquer Generals and Zero Hour; BIG4: Red Alert 3 and other SAGE games) | header, every record, the building tool's mark, the gaps between files; sizes that disagree, files that overlap or run past the end, paths listed twice or climbing out of their folder, and data hidden between files called out | — | single files, all as ZIP |
| RefPack-packed files (EA: Red Alert 3's packed files, Generals' “EAR” maps) | header, sizes; streams cut short, runs reaching before the start and data past the size the header gives called out | the file inside | the file |
| Petroglyph MEG archives (versions 1–3: Empire at War, the C&C Remastered Collection's music, sound, textures and config; version 3 encrypted with Grey Goo's, 8-Bit Armies' or The Great War: Western Front's key) | header, names, records; an encrypted one's key found and its tables shown decrypted in the hex view; one encrypted with a key not known called out; what the game relies on to find a file checked (records sorted by CRC, each CRC its name's, each index its place, a name for each), and names given twice, files sharing data or starting in the tables, and bytes no file uses called out | — | single files (decrypted), all as ZIP |
| SHP sprites (TD/RA, TS/RA2, Dune II, and TD/RA's Dune II-style cursors) | headers, frame table | all frames, animation, any palette | PNG frame, sheet, all frames |
| AUD audio (plain PCM, IMA and Westwood ADPCM) | header, every chunk; sizes that don't add up and hidden data called out | player | WAV |
| CPS pictures (PC and Amiga; uncompressed, LZW 12- and 14-bit, RLE, LCW) | header, palettes; damaged compressed data and hidden data called out | image (each palette, on the Amiga) | PNG |
| CMP pictures (CPS's predecessor: A Nightmare on Elm Street, DragonStrike; 4-bit RLE across or down, 8-bit RLE, LZW 12- and 14-bit) and Lands of Lore's packed .cmp files | header; damaged data and hidden data called out | image (EGA colors for 4-bit); the packed file inside | PNG |
| PCX pictures (256-color and 24-bit) | headers | image | PNG |
| WSA animations (C&C and Kyrandia; Dune II 1.00 and 1.07) | header, frame offsets, palette, every frame; buffer overruns and broken loops called out | all frames, animation | PNG frame, sheet, all frames |
| Terrain tile sets (.tem, .des, .win, .sno, .int, .icn) | header, tiles, cell map | the template assembled, each tile | PNG |
| Dune II mentat encyclopedia (MENTATA/H/O.ENG: an IFF of topics and their texts, compressed as the game does) | every topic and text; texts nothing points to called out | the encyclopedia as text, under its headings, with each topic's animation | — |
| Dune II map tiles (ICON.ICN: an IFF of 16-color tiles, their palettes, and which each uses) | every chunk; tiles, palettes and tables that don't agree called out | each tile, see-through edges as the game draws them | PNG |
| Dune II map tile groups (ICON.MAP: which of ICON.ICN's tiles make each crater, wall, landscape and building) | the index and each group by name, a building's states footprint by footprint; groups the game would misread called out | with ICON.ICN open, each group drawn, a building's states side by side | PNG |
| Dune II scripts (BUILD.EMC, UNIT.EMC, TEAM.EMC: an IFF of entry points and bytecode) | every chunk; each structure's, unit's or team's script, every instruction decoded, the game's routines named (from OpenDUNE); opcodes, operations and routines the game lacks, and jumps that land wrong, called out | the scripts as a listing, one instruction a line, jump targets marked | — |
| Dune II credits (CREDITS.ENG, .FRE, .GER: 1.07's, in ENGLISH.PAK and loose) | every row and the strings in it, each style byte named (title, role, name, small print), the separators and the NUL; style bytes where the game wouldn't read them, and a missing NUL, called out | the credits laid out as the game draws them, roles to the left of the middle and names to the right | — |
| Dune II settings (DUNE.CFG from its setup, decoded from its XOR; OPTIONS.CFG from the game's options screen) | each setting, the sound drivers named from the game's own lists, the language, the checksum; what DUNE2.EXE's own start-up code does with them (every graphics value it takes means the same; Miles's FM music drivers swapped for its own AdLib player); settings the game would refuse called out | — | — |
| Dune II gray remap (GRAYRMAP.TBL: 256 bytes, the color drawn in place of each, to gray out what the factory can't offer yet) | each color and what it becomes; with IBM.PAL open, their colors, and any that aren't gray | the palette before and after | PNG |
| VQA video (TD/RA version 2; high color: Dune 2000's version 2, TS's version 3) | chunk map, VQHD | player with sound | PNG frame, all frames, WAV |
| Isometric tiles (TS/RA2 .tem, .sno, .urb, .des, .lun, .ubn) | header, every cell | assembled, each cell | PNG |
| Voxel models (.vxl) and animations (.hva) | headers, limbs, matrices | 3D viewer (turn, zoom, animate; turret and barrel placed by art.ini; lit by each voxel's normal), each limb from four sides | PNG |
| Voxel lighting tables (voxels.vpl) | header, tables | the palette at each light level | PNG |
| WAV sound (PCM, IMA ADPCM, and Microsoft ADPCM as the Remastered Collection's music uses) | chunks, format | player | WAV |
| Creative Voice (.voc: 8- and 16-bit PCM, A-law, µ-law, Creative ADPCM at 4, 2.6 and 2 bits; Dune II's sounds) | header, every block (sound, silence, markers, text, repeats) | player | WAV |
| RA2 sound banks (audio.idx with audio.bag) | every sound | each sound as a WAV | WAV |
| CSF string tables (RA2) | every label | text | — |
| LOC string tables (the Remastered Collection's text and credits, in Config.meg) | header, every record, value and key | text | — |
| Sprite frame placements (.meta: the C&C Remastered Collection's, beside each TGA frame in its sprites' ZIPs) | the whole frame's size and the crop box, each number named; a box outside the frame, or not the size of the TGA beside it, called out | the frame in its place, with the TGA beside it; a ZIP of such frames plays as its animation | — |
| Petroglyph chunk files (the Remastered Collection's .bui UI layouts, .cfx, .bfd, .gtl, .gpd, .cpd, .sob; undocumented, so most ids are unnamed) | header; once uncompressed, every chunk and property | outline of a layout's widgets, or the file's strings | the uncompressed file |
| Bink video (RA2's movies) and Bink 2 (the Remastered Collection's) | header, frame index | player with sound, a choice of sound track, alpha over a checkerboard; decoded by FFmpeg's Bink decoders and an unmerged Bink 2 decoder, compiled to WebAssembly | PNG frame, all frames, WAV |
| Maps (TD .bin with its mission INI, RA [MapPack] in mission INIs) | every cell, every object | drawn with the game's tiles, ore, walls, trees, craters, buildings, units and infantry (in each side's color) once the theater archive is open, with a switch to draw over it the mission's trigger zones, waypoints, triggers on objects (each trigger in words) and the computer's base rebuild order; terrain kinds with a key | PNG |
| TD recorded games (RECORD.BIN in TRANSIT.MIX: the 1995 game's attract-mode demo) | every frame's view, selection and events, each checked | the commands, by kind, in plain words | |
| TS and RA2 maps (.map, .mpr, .yrm; inside .mmx/.yro) | sections, cells, overlays, objects | drawn with the game's tiles, ore, walls, bridges, trees, buildings (with their animated parts, defense turrets and damage), infantry and lit voxel vehicles (in each side's color) once the main archive is open (otherwise by height); the map's own preview | PNG |
| Fonts (.fnt: TD/RA 4-bit, TS 8-bit; 1-bit BitFonts: TS/RA2 Unicode, RA2's map editor, Nox; Westwood's v2, of Eye of the Beholder) | header, each character; pixels hidden past a glyph's width, unused glyphs and data after the end called out | every character | PNG |
| Dune 2000 fonts (FONT.FNT, FONTCOL.FNT) | header, the leftover addresses, each character, named by the letters FONT.BIN draws with it; a moved first code and a drawn space called out | every character | PNG |
| Dune 2000 graphics (.r8, .r16: tile sets, sprites, cursors, the sidebar's labeled parts) | every frame's header, pixels and palette, the zeros between, the positions on the screen; frames wanting a palette none before them has called out | sprites in the game's palette (with PALETTE.BIN open), or a sheet in each frame's own colors; the sidebar's parts in their places on the screen, over its backdrop | PNG |
| Dune 2000 screen backdrop (UIBB.R8, UIBB.R16: a bare 640 × 400 picture) | the pixels | the screen, in the game's palette (with PALETTE.BIN open) or 16-bit | PNG |
| Dune 2000 character map (FONT.BIN) | the font code for each character | a table of every character and its code | — |
| Dune 2000 word filter (NL.CFG: the chat's hidden words, each byte raised by 10) | every line | the list, shifted back | — |
| Dune 2000 maps (.map: the campaign's, with the tile set their mission names, and the multiplayer maps, named from TEXT.UIB) | size, every cell's tile and special number, each named; tiles past a tile set's called out | drawn with the map's tile set (with it and PALETTE.BIN open), with a switch for spice, where players start, spice blooms, and each side's buildings and units | PNG |
| Dune 2000 string tables (.uib: TEXT.UIB, SAMPLES.UIB) | every key and its text | the texts in a table, by mission and kind | — |
| Dune 2000 screen layouts (.uil) | every line; lines no control closes called out | the layout a control at a time, each text key with what it says in TEXT.UIB | — |
| Dune 2000 missions (.mis) | each side's house, tech level, money and AI (every named field), the allegiances, every event and condition, the tile set and time limit; conditions and kinds that don't exist called out | the sides, and the script in words (“Reinforcement: … \| 3 × Light Inf, when C3”), messages from TEXT.UIB, units and buildings from Templates.bin | — |
| Dune 2000 rules (Templates.bin) | every unit, building, weapon and explosion template, each field named and what it refers to; references past their tables called out | a table of units, buildings and weapons | — |
| Dune 2000 sound effects (SOUND.RS) | the list | each WAV file | WAV |
| Dune 2000 tables (TILEATR*.BIN, TILEDATA.BIN, SPEED.BIN, ARMOUR.BIN, BUILEXP.BIN, CIRCLES.BIN, VARS.BIN, TECHPOS.BIN, COLOURS.BIN) | every entry, named | tables of what they hold; the house colors and sight circles drawn | PNG |
| Dune 2000 shading tables (PALETTE.RES) | every table, and what each of the game's does | the tables a row each, through PALETTE.BIN | PNG |
| Dune 2000 font palette, menu colors, menus and campaign (FONTCOL.FPL, COLOURS.UIB, MENUS.UIB, CAMPAIGN.UIB) | every entry | swatches; tables | — |
| Eye of the Beholder levels (.INF, packed as a CPS; .DRO, .ELO unpacked) | the files it's made of, its doors and timers, the 30 monsters it starts with, what each maze number is (wall, decoration, what passes), its script as bytes, and each cell that runs it and when; scripts that start outside the script and cells listed twice called out | tables of its monsters, maze numbers and cells | — |
| Eye of the Beholder mazes (.MAZ) | every cell's four sides, named, and what the level's .INF makes of its own numbers | the map, walls, doors, stairs and decorations in color | PNG |
| Eye of the Beholder wall tiles and view (.VCN, .VMP; .ECN, .EMP for EGA) | the tiles and their two color tables; the floor and ceiling and each kind of wall's tile numbers | the tiles; the view drawn from them as the game draws it, down a corridor and facing each kind of wall, in the level's palette | PNG |
| Eye of the Beholder decorations, items and item types (.DAT, ITEM.DAT, ITEMTYPE.DAT) | every decoration, rectangle, item and type, named; rectangles past their picture and names past the list called out | tables | — |
| Eye of the Beholder saved game and level states (EOBDATA.SAV, LEVELS.TMP) | the six characters (every field named), where the party is, the script's flags, all 500 items, and each level as the party left it: its maze unpacked and its monsters | the party; each level's map as it stands, with the party on it | PNG |
| PAL palettes | each color | swatches, use for sprites | — |
| JASC palettes (Paint Shop Pro's text palettes, as Dune 2000's setup has) | every line; missing colors and values over 255 called out | swatches, use for sprites | — |
| String tables (.eng, .ger, .fre; Dune II's compressed ones decompressed) | offsets, each string | numbered list, in DOS's characters (C&C's accents, box lines) | — |
| Color remap tables (TD .mrf) | each table | the palette through each table | PNG |
| Chronal vortex frames (RA .lut) | every pixel | warp and shading | PNG |
| VQP palette blending tables | tables | first table | — |
| TD palette blending tables (the 64 KB .pal files in UPDATE.MIX, for drawing screens at twice the size) | each color's row; where the game uses it; colors the palette it was made from repeats; pairs that blend differently by which comes first | the table as a picture, in the palette picked | — |
| INI files | sections and entries | text; for rules.ini, a table of every unit and building (name, cost, strength, art) linking to its sprite or voxel model | — |
| XCC local mix database | names | list | — |
| JPEG pictures (baseline, extended, progressive; JFIF, EXIF, XMP, ICC, Adobe and other APPn segments) | every segment to the T.81 parameters, EXIF tags | image | PNG, EXIF and JFIF thumbnails |
| TIFF pictures (strips and tiles; none, PackBits, LZW, Deflate, JPEG, CCITT fax; bilevel to CMYK, YCbCr and L\*a\*b\*; DNG, NEF and CR2 previews) | header, every IFD and tag | every page | PNG, embedded JPEGs |
| DDS textures (DirectDraw Surfaces: the C&C Remastered Collection's art; DXT1 to DXT5, ATI1, ATI2, uncompressed by masks, and DX10's DXGI formats) | the header and pixel format field by field, the DX10 header, each surface (every mipmap level, cube face, array texture and volume slice); a mipmap count too big for the size, and surfaces cut short, called out; BC6H, BC7 and floating-point formats named, not drawn | the texture's top level, or each face of a cube map | PNG |
| TGA pictures (Truevision Targa and TGA 2.0: color-mapped, true color and gray, plain and run-length encoded, 8 to 32 bits; the Remastered Collection's sprite frames) | the header, image ID, color map and pixels; TGA 2.0's footer, extension area (author, comments, date, software, gamma, key color, alpha meaning), postage stamp, developer directory, color correction and scan line tables; packets that cross rows and colors outside the map called out | the picture, and its postage stamp | PNG |
| BMP pictures (Windows bitmaps, 1 to 32 bits a pixel uncompressed, and run-length compressed at 4 and 8 (RLE4, RLE8: Internet Explorer 3's and Windows' own bitmaps); TS's and RA2's launchers and autorun screens, 00000409.256 and .016) | file and bitmap headers, every color, pixels, the padding Windows programs add; sizes that don't agree, colors past the table, runs that fall outside the picture or end without their end mark, bytes nothing points to called out | image (what a compressed one skips, see-through) | PNG |
| PNG pictures (every color type and depth, Adam7) | every chunk, text | image | PNG |
| GIF pictures and animations (87a, 89a; interlaced, transparency, local color tables, every disposal) | header, screen, color tables, every extension and frame | image; animations play with their own timing | PNG frame, all frames |
| MP3 and other MPEG audio | ID3 tags, frames | player | MP3 |
| Ogg (Vorbis, Opus, FLAC; Speex and Theora described, not played) | every page, codec headers, tags | player | Ogg |
| Flash movies (SWF, plain or zlib-compressed) | header and every tag by frame, to the SWF 19 fields | metadata | bitmaps (JPEG, PNG), sounds (MP3; PCM, ADPCM and Nellymoser as WAV), streamed sound, video as FLV, binary data, fonts, ABC bytecode, the uncompressed movie |
| Pixel Bender kernels (.pbj) | every record and instruction | disassembly | — |
| TrueType and OpenType fonts (TrueType and CFF outlines, CID-keyed; collections) | table directory, head, hhea, maxp, name, OS/2, post, cmap, CFF | every glyph, the names | PNG |
| CFF fonts on their own (.cff, and the Type1C and CIDFontType0C fonts PDFs embed) | the header, every INDEX and DICT (the Top DICT's names and metrics, each Private DICT), the charset, encoding and FDSelect; formats CFF doesn't have called out | every glyph | — |
| Windows programs and libraries (PE: .exe, .dll, .sys and the rest, 32- and 64-bit, and Win32s 1.30's own DLLs, whose header's magic is 0) | MZ, PE and optional headers, every data directory, the sections and the tables in each: imports, exports, resources (type, name, language), base relocations, debug info (the PDB's path), TLS callbacks, the .NET header, signatures, MinGW's symbols; Microsoft's Rich header, its checksum checked; inside the resources: bitmaps, version information, string tables, message tables, dialogs, menus and shortcut keys (with the menu item each key's command is), field by field; its Authenticode signature (who signed it, who vouched for them, the program's hash, the timestamp); sections that look packed, and bytes nothing points to, called out, with what they look like | the imports and exports as a table, the strings and messages as a table, bitmaps, the version information, the manifest, and each dialog drawn as it's laid out, with the icons and bitmaps it shows | each resource; bitmaps as .bmp files; dialogs as .res files that carry the icons and bitmaps they show; string tables and message tables, which open as such; each icon and cursor group as an .ico or .cur; each signature; bytes nothing points to |
| Linear Executables (LE, LX: 32-bit DOS programs for DOS/4GW and DOS/32A, Windows 3 and 95 drivers, OS/2 2.0's programs) | the linear header (every field; a Windows driver's ID and version), the objects and their flags, the page table, resident and non-resident names, the entry table, the fixups for each page (decoded and counted by what they point to), the imported modules, every page under its object; the extender named when its stub names it; counts, pages and fixups that don't fit called out | the objects as a table | each object's bytes |
| 16-bit Windows modules (NE: Windows 3 programs, libraries and drivers, .fon fonts, icon libraries such as Dune II's DUNE2.ICO) | MZ and NE headers, segments, resources, names, imports; inside the resources: bitmaps, version information, string tables and dialogs, field by field; the linker's debug info after it (CodeView's, or Borland's, and the empty header TD's installers end with); bytes nothing points to called out; one with no code under another name is warned about, one with code is dangerous | bitmaps, the strings as a table, the version information, each dialog drawn (icons and cursors open from Contents) | each resource; bitmaps as .bmp files; string tables and dialogs, which open as such; each icon and cursor group as an .ico or .cur, which opens and draws |
| DOS programs (MZ .exe: Dune II's DUNE2.EXE and SETUP.EXE, and other DOS games) | the header (sizes, memory, where it starts, the stack, the checksum checked), the relocations by segment, TLINK's, LZEXE's and PKLITE's marks; a self-extracting ZIP after the program, with the names of its files; a DOS extender's modules bound after it (DOS/16M, DOS/4GW: every header field) and the 32-bit program (LE) they run, read as below, as TD's and Counterstrike's README.EXE and _SETUP.EXE have them; Borland's overlays (FBOV): TLINK's table of segments, each overlay's stub, code and fixups; an image past the file's end, a start outside it, relocations and fixups pointing outside, called out, and what's after the image left to the usual checks | the segments, from TLINK's table: what each is, how big, where in the file | each overlay's code; a self-extractor's ZIP; each DOS/16M module (.EXP, which opens on its own), the bound program and its objects |
| XMIDI music (.xmi, and Dune II's .c55, .pcs, .tan: Miles's MIDI, in IFF) | the directory, each sequence's instruments, branch points, loops and events; which sequences Dune II plays as music; events a MIDI file can't hold, notes that run out, loops nested too deep, and counts that disagree called out | each sequence's piano roll, and up to 4 minutes of them played through Chimera's simple synthesizer (the game's music first) | each sequence as a standard MIDI file (.mid), its loops played out |
| MIDI music (.mid: standard MIDI files, formats 0 to 2) | the header and each track; times through the tempo map (or in frames); running status; tracks and events that break the specification called out | a piano roll, and the song played through Chimera's simple synthesizer | — |
| Westwood AdLib music (.adl: Eye of the Beholder, Dune II, Kyrandia, Lands of Lore; versions 1 to 4) | the track, program and instrument tables; every program's commands, named (notes, repeats, jumps, instruments, drums), and each instrument's chip registers; which tracks Dune II plays as music; repeats that land out of step, commands the player lacks, missing programs and instruments called out | each track, the program it starts, and the voices that one starts; the music played as the game plays it (Westwood's player on an emulated AdLib), each track on a timeline of its notes: the tracks Dune II plays as music, or in other games' files those that start the conductor | each played track as WAV |
| Westwood sound drivers (.drv: Dune II's ALFX.DRV for AdLib and PCSOUND.DRV for the PC speaker; Kyrandia's are built the same way) | the two entry points, the dispatcher, all 18 functions by name (from ScummVM's reimplementation) with what each takes and which do nothing, the version and size each reports, ALFX's table of .ADL music commands, PCSOUND's note pitches, and the timer rate Dune II gives each; functions outside the file or in the tables, and a size that doesn't match, called out | — | — |
| Miles sound drivers (AIL 2 .adv: Dune II, Kyrandia and other DOS games of 1992–93) | the copyright, every function by name and where its code is, the description (music or digital, port, IRQ, DMA, timer rate) and the devices it drives; functions AIL never calls, or whose code is outside the file or in the tables, called out | — | — |
| HMI sound drivers (SOS .386 libraries: C&C's HMIDRV.386 and HMIDET.386) | every driver's header, from HMI's SOS.H: its device and the DOS extender it was built for, its own banner and device name | the drivers as a table | each driver's code |
| Signatures and certificates (PKCS #7 .p7s, as Windows programs' Authenticode signatures are, including the first kind from 1996; bags of certificates, .p7b and .spc, Internet Explorer 3's among them; X.509 .cer, .crt, .der, version 1 as the first roots are) | every DER value, named: what was signed (for Authenticode, the program's hash), each certificate (subject, issuer, validity, key and its size, what it may sign), each signer and what they vouched for (signing time, program name and web address), timestamps (countersignatures and RFC 3161), nested signatures; a signer whose certificate is missing called out. Nothing is checked, only said | the certificates as a table | each certificate, as a .cer |
| Resource files (.res, 32-bit: what rc.exe, Wine's wrc and windres make; Warcraft II Remastered's; and a program's dialogs as Chimera saves them) | the empty first entry, every resource's header (type, name, language, flags) and data, and inside them what a program's are read for: bitmaps, version information, string and message tables, dialogs | the same as a program's: strings and messages as a table, bitmaps, version information, each dialog drawn with its icons and bitmaps | each resource, as a program's are |
| Windows version information (VS_VERSION_INFO, saved from a program's resources; 16- and 32-bit) | every node: the fixed numbers (file and product version, flags, what it's for, its kind), each string table by language and code page, each string with what it's for, the languages listed; parts that don't fit, and bytes nothing accounts for, called out | the strings as a table, by language | — |
| A Windows program's string tables, message tables, menus and shortcut keys, and a 16-bit module's dialogs, saved from it (they have no signature: they open as such when they come from the program) | each string or message with its ID (a string table's from its resource number); every item of a menu (classic or extended), its ID and how it's marked; each shortcut key (virtual key or character, with Ctrl, Alt, Shift) and its command; every byte of a dialog's header and each control: its kind, place, size, ID, class, text | the strings or messages as a table; the menu as it's laid out; the dialog drawn as it's laid out | — |
| Windows shortcuts (.lnk) | the header (flags, the target's attributes, times and size, the window, the hotkey), the target's ID list as shell items, the link info (the drive's type, serial and label, the local path or network share), the strings, every extra data block (the tracker's machine name and network card); a script host run with a command, arguments padded past what Windows' Properties dialog shows, web addresses in them, a document's icon on a program, a hidden window, and data after the end called out | what it runs, where, and its icon | — |
| Windows program information files (.pif) | the basic section (title, memory, program, folder, parameters, screen) and every section header; the sections' own settings shown whole, with what they name | — | — |
| Windows icons and cursors (.ico, .cur) | header, every entry and image: bitmap header, colors, pixels, mask; sizes that don't agree, masks saved as text, bytes nothing points to called out | every size (1 to 32 bits a pixel, and PNG), see-through as drawn | — |
| Animated cursors (.ani: Red Alert's cursor themes, Generals', Windows') | the RIFF header, the header (frames, steps, time a step, flags), each step's time and order, the title and author, and every frame's icon or cursor, field by field; counts that disagree, a sequence Windows won't follow, frames that aren't icons called out | the animation, played at its own times and in its own order | each frame, as a .cur or .ico |
| AVI video (Microsoft RLE at 8 and 4 bits a pixel, uncompressed at 1 to 32; PCM, Microsoft ADPCM, IMA ADPCM and MP3 sound: Internet Explorer 3's and Windows' animations) | the RIFF, the main header, each stream's header and format (bitmap header and palette, or WAVEFORMATEX), every chunk of the movie, palette changes, the index, OpenDML's AVIX; frames that draw past the picture or end early, counts that disagree, and an index that points wrong called out; other codecs named, not drawn | player with sound | each sound track, as WAV or MP3 |
| RTPatch patches (.rtp: Counterstrike's update to Red Alert) | the header, each record (kind, flags, the old and new versions of its file: name, attributes, size, date, checksums), the files and programs it carries; check bytes and checksums that don't match, programs that reach outside their files, records cut short called out | what it adds, deletes and changes, file by file, and how much of each changed file it keeps and adds | each file it adds; each file it changes, made from the old one when that's open beside it and checked against the patch's checksums |
| Microsoft cabinets (.cab: Internet Explorer's and DirectX's installers, Tiberian Sun's themes; stored and MSZIP) | the header (its set, the cabinets before and after it), every folder, file (size, date, attributes) and block (checksum checked, sizes); a signed one's Authenticode signature, read as a signature is; blocks that don't unpack, checksums that don't match, files past their folder called out; Quantum and LZX folders listed, not unpacked | the files as a table | each file |
| Compound files (OLE structured storage, versions 3 and 4: Word 6.0 to 2003's .doc, Counterstrike's README.WRI, .xls, .ppt, .msi, .msg; Tiberian Sun's and Red Alert 2's saved games) | the header, every sector (FAT, DIFAT, directory, mini FAT, mini stream, each stream's, free ones), every directory entry (name, type, siblings, child, class, times, first sector, size); the summary information (title, author, company, dates, program, counts) and the document summary, field by field; Word's version, whether it's a template, and how many characters each part has; chains that loop, run into each other or past the file, streams the directory's tree doesn't reach, sizes that don't agree, macros, and Word 6.0 templates under a document's name called out | Word's text (Word 6.0, 95, 97 and later), the streams as a table, the summary information as a table | each stream, the property sets opening as such |
| gzip (.gz, .tgz) | every member: its header (name, time, system, flags), its compressed data, CRC-32 and size; wrong CRCs and sizes, reserved flags and a cut-short file called out | the file inside | the file |
| Disc images (.iso: ISO 9660, with Joliet's and Rock Ridge's long names, El Torito's boot images; CDs, and DVDs' ISO 9660 side) | the system area, every volume descriptor named, the path tables, every directory and file (date, flags, pieces); numbers whose two copies disagree, files past the end, files hidden inside others, directories that loop, path tables that disagree with the directories, the two lists of names listing different files, hidden files, names that climb out of their folder, and data in sectors nothing uses called out | the files as a table | each file, the boot images |
| ZIP archives (.zip, and the Remastered Collection's sprite ZIPs, whose TGA frames and .meta placements play as an animation; and what's built on them: .jar, .docx and the other Office files, OpenDocument, EPUB, .apk; ZIP64; stored, Deflate and DCL implode) | every file's header, data and descriptor, the directory (each entry's system, attributes, extra fields named), the end records; each file's header compared with the directory, CRCs checked, and files that overlap, that the directory doesn't list, whose names climb out of the folder, or that appear twice called out; something in front of it (a self-extractor) found and accounted for; a cut-short one read from its files' headers; other methods and encrypted files listed, not unpacked | the files as a table | each file |
| Windows Help files (.hlp, Windows 3.1's and 95's: Westwood Chat's, Internet Explorer 3's; .ann and .gid's file system) | the header, the directory and every internal file (its space, what it uses, what it leaves free), each B+ tree page by page; \|SYSTEM's records (title, copyright, the topic it opens at, macros, icon, windows and their colors, language); \|FONT's faces and fonts; the phrase tables, old and Hall; the topic blocks; the title, context, keyword and map indexes; each picture's header, colors, data and hotspots; RoboHELP's stamp; pages and records that don't fit called out | the topics laid out as WinHelp drew them, in a window of their own: their fonts and colors, paragraphs (spacing, indents, alignment, borders, tab stops), tables, pictures in place, the non-scrolling band, and jumps and popups (in text and on pictures) that lead where they do, with Back, Contents and browsing; the index with each keyword's topics; the pictures | the topics as text, each picture as .bmp or .wmf, the icon, each internal file |
| Windows Help pictures (.shg, .mrb: SHED's hotspot pictures, MRBC's multi-resolution bitmaps) | the header, each picture's compressed numbers, colors, data and hotspots | each picture, and the hotspots as a table | each picture, as .bmp or .wmf |
| PDF documents (PDF 1.0 to 2.0, and Illustrator's .ai; encrypted with RC4 or AES when the password is empty, as most are) | the header, every object and its dictionary's keys, each stream's data (FlateDecode with its predictors, LZW, ASCII85, ASCIIHex, run lengths), every cross-reference table and stream, object streams, trailers, each revision an update added and what it changed; the file read both by its cross-reference table and by scanning for its objects, and where they disagree said (objects the table doesn't list or puts elsewhere, one number defined twice, a /Length that isn't where "endstream" is); every action and what sets it off, in words (when it opens, when page 3 opens, when a link is clicked): JavaScript, programs it starts, web addresses and network paths it opens, forms it sends; attachments checked against their size and MD5; signatures, and what was added after one; XFA forms and their scripts; names spelled with #xx escapes to hide them; the names a scanner looks for counted as stored and as read; decompression bombs stopped | each page's text (with /ActualText and ToUnicode maps), what it does and holds as a table, its JavaScript (shown, never run), the objects as a table | attachments, scripts, the XFA form, the XMP metadata, each signature (which opens as one), embedded fonts, pictures (JPEG and JPEG 2000 as stored, fax in a TIFF, others as PNG), every other stream decoded |
| Other text | — | text | — |

Sprites and voxels have a **Team color** picker: the games recolor 16 palette entries for the owner (176–191 in TD, 80–95 in RA, 16–31 in TS and RA2); the shades here are close to the games', not exact.

Voxels are lit by each voxel's normal, against the light the TS/RA2 mission editor uses; the normal tables are from that editor's source, which EA released under the GPL 3. The brightness range is gentler than the editor's, which washes colors out here.

Template names, TD template sizes, overlay and tree names, how ore and walls pick their frames, and the remap table and vortex layouts come from the GPL source of the Remastered Collection (`DEFINES.H`, `CDATA.CPP`, `ODATA.CPP`, `TDATA.CPP`, `CELL.CPP`, `DISPLAY.CPP`, `VORTEX.CPP`).

## Is it what it claims?

Every file gets the same checks, whatever its format, so a file that isn't what it's expected to be is called out, for looking into suspicious files as much as for learning formats:

- **Name and signature:** if the extension or the first bytes say one format (loosely: `GIF` is enough to claim a GIF) and the file doesn't read as it, that's flagged, with why it doesn't read as one and what it is instead. Each format that could fit is tried in turn, and **Open as** shows it as any of them.
- **After the end:** bytes past where the format ends (after a GIF's trailer, a PNG's IEND, a JPEG's last marker, or the last byte any field covers) are flagged and listed under Contents to open, unless they're a few zeros of padding.
- **What it really is:** files no parser reads are identified by signature (Windows, DOS, Linux and Mac programs, archives, Office documents, shortcuts and more) and by how random their bytes are. Nothing is guessed beyond that: what a disguised file holds is for you to work out, in the hex view.

Anything else opens in the hex view. The only files in the TD and RA Remastered data that still do are `record.bin` (a recorded game: TD writes its in-memory structures straight to disk, so the layout depends on the build) and two empty files; in TS and RA2's archives, nothing.

Some files need others: a map needs its theater's tiles and palette, and a TD map's `.bin` and `.ini` need each other. Every file opened or added in a session (and the archives inside it) stays available, and files find their companions there by name. **Files in use** (top right) lists them, with what each brought, and removes or adds them; they're kept until removed or the tab closes. A file's **Linked files** tab shows which files it used, from which archive and what for, and which it looked for but couldn't find, with **Add files…** to fix that. Drop several files at once to open the first with the rest alongside it. For TD, that's GENERAL.MIX with TEMPERAT.MIX (or DESERT.MIX, WINTER.MIX) and CONQUER.MIX for walls; for RA, MAIN.MIX with REDALERT.MIX for the palettes; for TS and RA2, the maps' archive with TIBSUN.MIX or RA2.MIX (and RA2MD.MIX for Yuri's Revenge). Voxel models find their animation, turret and barrel the same way.

MIX archives store a hash of each file name, not the name. Names come from the archive's own `local mix database.dat` (if XCC added one), a built-in list of common C&C names, the INIs in the archives you open (TS and RA2 keep no names, but `rules.ini`, `art.ini` and the theater INIs name nearly every asset; opening RA2's `ra2.mix` names 90–99% of most archives inside it), and any list you load with **Add names…**: XCC's `global mix database.dat`, a text file with one name per line, or the game's executable (TS's `Game.exe`, RA2's `gamemd.exe`), whose file names and name patterns (`E%02dSC%02d.MIX`) are read out of it. TS's speech files aren't named anywhere in the game, so they need XCC's list.

## Where files are read

Every file is parsed in a Web Worker (`src/engine`), never on the page: the session's files and everything inside them live there too, and the page only draws what comes back (video frames and other on-demand drawing are requests to the worker). If the worker goes quiet for 30 seconds in the middle of reading something, the page stops it, starts a new one with the session's files, and says so; after 3 seconds of reading, **Stop** does the same at once. A read that was stopped isn't tried again in the same session, so a file made to hang a parser can't take the page down in a loop, and its bytes are still shown. Each part of the page is also guarded, so a preview that fails says why while the rest stays usable.

## Adding a format

Each format is a plain TypeScript module that turns bytes into data. It never renders anything, so the UI stays generic:

1. Write a parser in `src/formats/` that exports a `FormatParser` (`src/core/types.ts`). `parse()` returns:
   - `fields`: a tree of `{ name, offset, length, value, note }`. This drives the structure tree and the hex coloring.
   - `entries` (optional): files held inside, which can be opened and extracted.
   - `preview` (optional): `images` (indexed pixels), `palette`, `audio` (WAV bytes) or `text`.
   - `overlays` (optional): bytes to show in place of the file's own, such as a decrypted header.
   - `wanted` (optional): which other file would let it show more.

   A parser that needs other files uses `context.find(name)`, and sets `companions: true` in the registry so it runs again when more files are opened.

   Parsers run in the parsing worker, so they mustn't touch the DOM. A preview's functions (a video's `frame`, a toggle's `off`) are called through the worker, and anything else in a result must survive `postMessage` (plain data and typed arrays).

   Be strict, since a file isn't always what it claims to be:
   - **Throw** when the file isn't the format at all (its parts don't fit, a header field is impossible), with a message saying what's wrong. The next likely format is tried, and the message is shown.
   - **Warn** about anything else the spec doesn't allow: sizes that disagree, values out of range, a missing end marker.
   - **Don't trust sizes, counts or offsets from the file.** Files made to crash parsers claim billions. Check them before allocating or looping with them, using `src/core/limits.ts`: `checkCount` (records must fit in the bytes there are), `pixelBuffer`/`checkPixels` (at most 64 megapixels), `checkBytes` (at most 512 MB), and a `Budget` for what all of a file's frames add up to. A limit stopping a parser is reported as a sign of a crafted file.
   - **Bound every loop** by the data, not just by a marker the file may never have.
   - **Don't spread file-sized lists into arguments** (`Math.max(...list)`, `push(...list)`): past a hundred thousand or so it overflows the stack. Use `minOf`, `maxOf` and `append` from `src/core/math.ts`.
   - **Mark every byte** in `fields`, including padding, so whatever comes after the format's end is caught. If the parser marks bytes past the end itself, it sets `end`.
   - If the format's files also go by other extensions in practice (TD's theater sprites named `.tem`), list them in `alsoNamed` so they aren't called misnamed.

   `src/formats/inspect.test.ts` puts each sample's first 16 bytes in front of the rest in base64, and expects each parser to refuse or flag it. Then run `npm run fuzz` (below), with game data if the format comes from there: it should report no findings.
2. Add a cheap `sniff()` and register both in `src/formats/index.ts`. The parser is loaded on demand.

## Development

```sh
npm install
npm run dev      # http://localhost:5173
npm test         # also checks samples/generated/, any other files in samples/, and the installed games it can find
npm run build    # static site in build/

# The tests that read real game files read them where the games are installed, and skip the games
# they can't find. Each run starts by saying which it found. To say where they are:
npm run test:setup                                # asks for each game's folder, checks it, and saves the answer
npm run test:setup -- dune2=/path/to/DUNE2        # or say it outright
# (Saved to game-data.local.json, which isn't committed. CHIMERA_DUNE2, CHIMERA_CNC_REMASTERED,
# CHIMERA_TIBERIAN_SUN and CHIMERA_RED_ALERT_2 override it. Without either, the usual places are looked in:
# samples/westwood/, and Steam's libraries.)

# Every MIX in the installed games, every archive nested in those, and every file inside them:
npm run test:game-data
CHIMERA_GAME_DATA=/path/to/CnCRemastered/Data/CNCDATA npx vitest run src/formats/gamedata.test.ts   # or other folders
# Several at once, separated by ":" (";" on Windows). That reads every file in full (about 8 minutes).

# Only which format each of those files is taken for, archive by archive, against saved counts (about 30 s):
npm run test:formats:save   # the counts now become the baseline (before changing a sniffer, or to accept a change)
npm run test:formats        # the counts now against the baseline: any difference fails, listed
# (The baseline is format-counts.local.json, which isn't committed.)

# Sample files made from scratch, ours to commit: a small valid file of each format that can be made
# without the original tools (src/testing/samples.ts). After changing the generator:
npm run samples  # writes samples/generated/; the tests check the committed files still match

# Broken and crafted versions of every sample (cut short, extreme header values, flipped bytes)
# through every parser, each in a worker capped in memory (1.5 GB, no swap, via systemd on Linux)
# and time (10 s), to find inputs that crash, hang or allocate wildly. Those are saved to fuzz/findings/.
npm run fuzz
npm run fuzz -- /path/to/CnCRemastered/Data   # also small files of each format from the archives there
npm run fuzz -- --format pif,ico               # only these formats' seeds: seconds, while working on one
npm run fuzz:repro -- fuzz/findings/<file>     # one finding, run through everything the app does with it
```

The built site carries a Content Security Policy (in `vite.config.ts`): it may load only its own files, sends nothing
anywhere, and requires Trusted Types, so no raw HTML can be put into the page. The one Trusted Types policy lets only the
parsing worker's script through (`src/engine/trusted-types.ts`). The dev server runs without it.

A `<meta>` policy doesn't reach the worker, where the files are parsed, so `public/.htaccess` (copied into `build/`)
sends the policies as headers on Apache, as cPanel hosts run it: the page's, with `frame-ancestors 'none'`, and the
worker's own, which allows only the site's scripts and the Bink decoder's WebAssembly. With them come `nosniff`,
`no-referrer`, `Cross-Origin-Opener-Policy` and a `Permissions-Policy` refusing the camera, microphone and the like. A
test keeps the header and the `<meta>` policy the same. Upload `build/` with its hidden `.htaccess`.

The built site is also an app. Its manifest (`src/lib/app-manifest.ts`, written by the build into
`manifest.webmanifest`) lets a browser install it, and offers it in the system's "Open with" for every extension the
readers know (Chrome and Edge); a file opened that way goes to the open window (`src/components/LaunchHandler.tsx`).
Its service worker (`src/pwa/service-worker.js`, built into `sw.js` with the list of every file the build wrote) keeps
the whole site, so it opens and reads files with no network. A new build takes over as soon as it's kept, from the next
page load; the version before stays kept, so a window still open on it loads its readers as before. The icons in
`public/icons/` are rendered from `chimera.ai`. The service worker only runs on the built site, over HTTPS or on
localhost.

The original webpack/JPG/SWF attempt is kept in `legacy/`.

## Bink (WebAssembly)

Bink is decoded by FFmpeg's Bink video and audio decoders and a Bink 2 video decoder built into the same FFmpeg, compiled to WebAssembly into one module, `src/formats/westwood/bink-wasm/bink.mjs` (about 780 kB), which loads only when a Bink file is opened. To rebuild it, with Docker running:

```bash
./wasm/bink/build.sh    # downloads FFmpeg (the release named in the script) and the Bink 2 decoder from its fork, builds in Emscripten's image
```

Only libavcodec's Bink decoders are built; the container is read in TypeScript (`src/formats/westwood/bink.ts`), and `wasm/bink/wrapper.c` is the small C API between them. RA2's and the Remastered Collection's movies have a single keyframe, so while a movie plays the decoder's reference frame is kept every 100 frames (further apart when that wouldn't fit in 256 MB), and a jump decodes only from the nearest one. To reach that frame, each build appends one accessor to the decoder (`bink-reference.c`, `bink2-reference.c`). Movies larger than 1080p play at half size, since converting a 4K frame and handing it to the page keeps up at 22 frames a second where half size manages 60; paused, and saved, a frame is full size.

FFmpeg has no Bink 2 video decoder. The one here is Paul B Mahol's, on Konstantin Shishkov's work, sent to FFmpeg in 2022 and never merged, as kept with fixes in the fork https://github.com/mrtnmtth/FFmpeg-bink2. The fork is FFmpeg as of May 2022; its three decoder files are taken from it at a pinned commit and built into FFmpeg 7.1 beside its Bink decoders (`bink2-ffmpeg-7.1.patch` registers the decoder and ports it to 7.1's internals, decoding every frame the same as on the fork). Four more patches in `wasm/bink/` fix what was found wrong with it on the Collection's movies, checked frame for frame against Bink's own player: the color drifted to magenta because chroma motion compensation rounded twice (`bink2-chroma-mc.patch`); some movies with an alpha plane failed on most of their frames, because a frame can carry no alpha data, its plane then one value from its flags (`bink2-alpha.patch`, checked against frames RAD Video Tools exported with alpha); a residual's DC was clamped to half its range, so a cut from dark to bright came out 62 levels short (`bink2-inter-dc.patch`); and a damaged file could write past an array, found with AddressSanitizer (`bink2-block-flags.patch`). All four were sent to the fork as a pull request (the alpha fix before its fill was widened to the whole decoded area). Bink 2 also stores full-range color, where Bink 1's is studio range. FFmpeg, the decoder and the fork are LGPL 2.1+ (see the module's `LICENSE.ffmpeg.md`).

## References

- [MIX format](https://xhp.xwis.net/documents/MIX_Format.html), Olaf van der Spek. The Blowfish key derivation here is the spec's bignum code reduced to `BigInt` RSA; the tests check it against the spec's C++ compiled as-is.
