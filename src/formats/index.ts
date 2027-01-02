import type { FormatDescriptor, FormatParser } from '../core/types';
import { sniffChunkFile } from './chunks/sniff';
import { sniffGif } from './gif/sniff';
import { sniffJbig2 } from './jbig2/sniff';
import { sniffJpeg } from './jpeg/sniff';
import { sniffJpeg2000 } from './jpeg2000/sniff';
import { sniffLoc, sniffMeg, sniffSpriteMeta } from './meg/sniff';
import { sniffEmf, sniffWmf } from './metafile/sniff';
import { sniffMix, sniffXccDatabase } from './mix/sniff';
import { sniffOgg } from './ogg/sniff';
import { sniffBmp } from './bmp-sniff';
import { sniffIco } from './ico-sniff';
import { sniffAni } from './ani-sniff';
import { sniffAvi } from './avi-sniff';
import { sniffCab } from './cab-sniff';
import { sniffCfb } from './cfb/sniff';
import { sniffRtPatch } from './rtpatch/sniff';
import { sniffZip } from './zip-sniff';
import { sniffPdf } from './pdf/sniff';
import { sniffDds } from './dds-sniff';
import { sniffTga } from './tga-sniff';
import { sniffDune2000Font, sniffDune2000FontMap } from './dune2000/font-sniff';
import { sniffMission } from './dune2000/mission-sniff';
import { sniffSoundRs } from './dune2000/sound-rs-sniff';
import {
    sniffArmour,
    sniffBuildingExplosions,
    sniffCampaign,
    sniffCircles,
    sniffPaletteRes,
    sniffSpeed,
    sniffTileAttributes,
    sniffTileData,
    sniffUiColours,
    sniffUiMenus,
} from './dune2000/tables-sniff';
import { sniffTemplates } from './dune2000/templates-layout';
import { sniffDune2000Graphics } from './dune2000/graphics-sniff';
import { sniffDune2000Map } from './dune2000/map-sniff';
import { sniffBig } from './big-layout';
import { sniffCdRaw } from './cd-raw/sniff';
import { sniffCue } from './cue/sheet';
import { sniffIso } from './iso/layout';
import { sniffLnk } from './lnk/sniff';
import { sniffTnef } from './tnef-sniff';
import { sniffRefPack } from './refpack-sniff';
import { sniffDecorations, sniffEobFont, sniffInf, sniffItems, sniffItemTypes, sniffLevelStates, sniffMaze, sniffSave, sniffVcn, sniffVmp } from './eob/sniff';
import { sniffD2kLayout, sniffD2kStringTable } from './dune2000/strings-sniff';
import { sniffWordFilter } from './dune2000/word-filter-sniff';
import { sniffJascPalette } from './jasc-pal-sniff';
import { sniffShg, sniffWinHelp } from './winhelp/sniff';
import { sniffInstallShieldEngine, sniffInstallShieldPkg, sniffInstallShieldScript, sniffInstallShieldZ } from './installshield/sniff';
import { sniffNe } from './ne-sniff';
import { sniffPe } from './pe-sniff';
import { sniffMz } from './mz-sniff';
import { sniffDos16mModule } from './dos16m-sniff';
import { sniffLe } from './le-sniff';
import { sniffCertificate, sniffPkcs7 } from './pkcs7-sniff';
import { sniffPif } from './pif/sniff';
import { sniffVersion } from './version-sniff';
import { sniffRes } from './res-sniff';
import { sniffAil } from './ail-sniff';
import { sniffSos } from './sos-sniff';
import { sniffDrv } from './westwood/drv-layout';
import { sniffMidi } from './midi/midi-sniff';
import { sniffAdl } from './westwood/adl-layout';
import { sniffDuneCredits } from './westwood/dune2-credits-layout';
import { sniffVoc } from './voc-sniff';
import { sniffTiff } from './tiff/sniff';
import { sniffPng } from './png/sniff';
import { sniffAfm, sniffCff, sniffFont as sniffSfnt, sniffPfm, sniffType1 } from './font/sniff';
import { sniffMp3, sniffPbj, sniffSwf } from './swf/sniff';
import { sniffSol } from './sol/sniff';
import { sniffFlv } from './flv/sniff';
import { sniffRtf } from './rtf/sniff';
import {
    sniffAud,
    sniffBink,
    sniffCsf,
    sniffGaba,
    sniffUnicodeFont,
    sniffCmp,
    sniffCps,
    sniffFont,
    sniffIcnD2,
    sniffIconMap,
    sniffEmc,
    sniffXmi,
    sniffDuneCfg,
    sniffDuneOptions,
    sniffMentat,
    sniffIni,
    sniffMapTd,
    sniffTdRecording,
    sniffPak,
    sniffPal,
    sniffPcx,
    sniffShpD2,
    sniffShpTd,
    sniffShpTs,
    sniffStrings,
    sniffText,
    sniffTiles,
    sniffTmp,
    sniffVqa,
    sniffHva,
    sniffVortex,
    sniffVpl,
    sniffVxl,
    sniffWav,
    sniffVqp,
    sniffBlendTable,
    sniffWsa,
} from './westwood/sniff';

/**
 * Every format the app knows. The sniffers are small and always loaded; each
 * parser loads the first time a file of its type is opened. To add a format,
 * add an entry here.
 */
/** The games name a theater's sprites (trees, ore, bibs) for the theater, as they do its tiles. */
const THEATERS = ['tem', 'sno', 'des', 'win', 'int', 'jun', 'urb', 'lun', 'ubn'];
/** Dune II 1.07 names the sprites and pictures with words on them for the language (CHOAM.ENG, HERALD.ENG), as it does its text. */
const LANGUAGES = ['eng', 'fre', 'ger', 'ita', 'spa'];

const parserOf = (load: () => Promise<{ default: FormatParser }>) => () => load().then((m) => m.default);

/** In order of how sure a successful sniff is: text matches almost anything, so it's last. */
export const FORMATS: FormatDescriptor[] = [
    // Before MIX: a cursor starts with the same 4 bytes as an encrypted MIX, whose header can't be checked. An icon's can.
    { id: 'ico', name: 'Icon or cursor (ICO, CUR)', extensions: ['ico', 'cur'], sniff: sniffIco, thumbnail: true, load: parserOf(() => import('./ico')) },
    { id: 'mix', name: 'Westwood MIX archive', extensions: ['mix'], sniff: sniffMix, load: parserOf(() => import('./mix')) },
    { id: 'meg', name: 'Petroglyph MEG archive', extensions: ['meg'], sniff: sniffMeg, load: parserOf(() => import('./meg')) },
    // Chrome, Quake and others use .pak too, so the name alone says nothing.
    { id: 'installshield-z', name: 'InstallShield 3 archive', extensions: ['z', 'lib'], sniff: sniffInstallShieldZ, byNameAlone: false, load: parserOf(() => import('./installshield')) },
    // Microsoft's COMPRESS names the programs it packs .ex_ too, so the name alone says nothing.
    {
        id: 'installshield-engine',
        name: 'InstallShield 3 setup files (_INST32I.EX_)',
        extensions: ['ex_'],
        sniff: sniffInstallShieldEngine,
        byNameAlone: false,
        load: parserOf(() => import('./installshield/engine')),
    },
    // Windows' Internet settings and others are .ins too, so the name alone says nothing.
    {
        id: 'installshield-ins',
        name: 'InstallShield script (SETUP.INS)',
        extensions: ['ins'],
        sniff: sniffInstallShieldScript,
        byNameAlone: false,
        load: parserOf(() => import('./installshield/script')),
    },
    // macOS and PlayStation installers are .pkg too, so the name alone says nothing.
    {
        id: 'installshield-pkg',
        name: 'InstallShield 3 package list',
        extensions: ['pkg'],
        sniff: sniffInstallShieldPkg,
        byNameAlone: false,
        companions: true,
        load: parserOf(() => import('./installshield/pkg')),
    },
    { id: 'pak', name: 'Westwood PAK archive', extensions: ['pak'], sniff: sniffPak, byNameAlone: false, load: parserOf(() => import('./westwood/pak')) },
    { id: 'dds', name: 'Texture (DDS)', extensions: ['dds'], sniff: sniffDds, thumbnail: true, load: parserOf(() => import('./dds')) },
    { id: 'shp-td', name: 'Sprite (TD/RA SHP)', extensions: ['shp'], alsoNamed: THEATERS, sniff: sniffShpTd, load: parserOf(() => import('./westwood/shp-td')) },
    { id: 'shp-ts', name: 'Sprite (TS/RA2 SHP)', extensions: ['shp'], alsoNamed: THEATERS, sniff: sniffShpTs, load: parserOf(() => import('./westwood/shp-ts')) },
    { id: 'shp-d2', name: 'Sprite (Dune II-style SHP)', extensions: ['shp'], alsoNamed: LANGUAGES, sniff: sniffShpD2, load: parserOf(() => import('./westwood/shp-d2')) },
    {
        id: 'aud',
        name: 'Westwood audio',
        extensions: ['aud', 'juv', 'v00', 'v01', 'v02', 'v03', 'r00', 'r01', 'r02', 'r03'],
        sniff: sniffAud,
        sound: true,
        load: parserOf(() => import('./westwood/aud')),
    },
    // Before CPS: an old CMP's RLE could look like a CPS header, but only a CMP decodes to exactly a picture.
    { id: 'cmp', name: 'Picture (CMP)', extensions: ['cmp'], sniff: sniffCmp, load: parserOf(() => import('./westwood/cmp')) },
    // Lands of Lore's .cmp sprites are CPS-style packed files.
    // Eye of the Beholder packs its wall tiles, levels and more this way, under their own names.
    { id: 'cps', name: 'Picture or packed file (CPS)', extensions: ['cps', 'cmp'], alsoNamed: LANGUAGES, sniff: sniffCps, wraps: true, load: parserOf(() => import('./westwood/cps')) },
    { id: 'vqa', name: 'Video (VQA)', extensions: ['vqa'], sniff: sniffVqa, load: parserOf(() => import('./westwood/vqa')) },
    { id: 'tmp', name: 'Isometric tiles (TS/RA2)', extensions: ['tmp', 'tem', 'sno', 'urb', 'des', 'lun', 'ubn'], sniff: sniffTmp, load: parserOf(() => import('./westwood/tmp')) },
    { id: 'vxl', name: 'Voxel model (TS/RA2)', extensions: ['vxl'], sniff: sniffVxl, companions: true, load: parserOf(() => import('./westwood/vxl')) },
    { id: 'vpl', name: 'Voxel lighting tables (VPL)', extensions: ['vpl'], sniff: sniffVpl, load: parserOf(() => import('./westwood/vpl')) },
    { id: 'hva', name: 'Voxel animation (HVA)', extensions: ['hva'], sniff: sniffHva, load: parserOf(() => import('./westwood/hva')) },
    { id: 'wav', name: 'Sound (WAV)', extensions: ['wav'], sniff: sniffWav, sound: true, load: parserOf(() => import('./wav')) },
    { id: 'csf', name: 'String table (CSF)', extensions: ['csf'], sniff: sniffCsf, load: parserOf(() => import('./westwood/csf')) },
    // Installers name their localized text .loc too (MindSpring's, on Dune 2000's CD), so the name alone says nothing.
    { id: 'loc', name: 'Petroglyph string table (LOC)', extensions: ['loc'], sniff: sniffLoc, byNameAlone: false, load: parserOf(() => import('./meg/loc')) },
    {
        id: 'sprite-meta',
        name: 'Sprite frame placement (C&C Remastered .meta)',
        extensions: ['meta'],
        sniff: sniffSpriteMeta,
        companions: true,
        load: parserOf(() => import('./meg/sprite-meta')),
    },
    { id: 'gaba', name: 'Sound bank index (GABA)', extensions: ['idx'], sniff: sniffGaba, companions: true, load: parserOf(() => import('./westwood/gaba')) },
    { id: 'bag', name: 'Sound bank data (RA2)', extensions: ['bag'], sniff: () => false, load: parserOf(() => import('./westwood/bag')) },
    {
        id: 'bink',
        name: 'Bink video',
        extensions: ['bik', 'bk2'],
        sniff: sniffBink,
        // The decoders (WebAssembly) load with the parser.
        load: parserOf(() => import('./westwood/bink').then(async (m) => (await m.ready(), m))),
    },
    {
        id: 'r8',
        name: 'Graphics (Dune 2000 R8, R16)',
        extensions: ['r8', 'r16'],
        sniff: sniffDune2000Graphics,
        byNameAlone: false,
        companions: true,
        thumbnail: true,
        load: parserOf(() => import('./dune2000/graphics')),
    },
    // A .r8 or .r16 that isn't graphics: the screen's backdrop (UIBB), a bare 640 × 400 picture, when it's that long.
    { id: 'r8-screen', name: 'Screen backdrop (Dune 2000 UIBB)', extensions: ['r8', 'r16'], sniff: () => false, companions: true, thumbnail: true, load: parserOf(() => import('./dune2000/screen')) },
    { id: 'font-map-d2k', name: 'Character map (Dune 2000 FONT.BIN)', extensions: ['bin'], sniff: sniffDune2000FontMap, byNameAlone: false, load: parserOf(() => import('./dune2000/font-map')) },
    // Before text, which it also is: each byte shifted, so it can't be read as it is.
    { id: 'word-filter-d2k', name: 'Word filter (Dune 2000 NL.CFG)', extensions: ['cfg'], sniff: sniffWordFilter, byNameAlone: false, load: parserOf(() => import('./dune2000/word-filter')) },
    { id: 'mission-d2k', name: 'Mission (Dune 2000)', extensions: ['mis'], sniff: sniffMission, byNameAlone: false, companions: true, load: parserOf(() => import('./dune2000/mission')) },
    {
        id: 'templates-d2k',
        name: 'Rules (Dune 2000 Templates.bin)',
        extensions: ['bin'],
        fileNames: ['templates.bin'],
        sniff: sniffTemplates,
        byNameAlone: false,
        load: parserOf(() => import('./dune2000/templates')),
    },
    { id: 'sound-rs', name: 'Sound effects (Dune 2000 SOUND.RS)', extensions: ['rs'], sniff: sniffSoundRs, byNameAlone: false, load: parserOf(() => import('./dune2000/sound-rs')) },
    {
        id: 'tileatr-d2k',
        name: 'Tile attributes (Dune 2000 TILEATR)',
        extensions: ['bin'],
        fileNames: [1, 2, 3, 4, 5, 6, 7].map((n) => `tileatr${n}.bin`),
        sniff: sniffTileAttributes,
        byNameAlone: false,
        companions: true,
        load: parserOf(() => import('./dune2000/tile-attributes')),
    },
    {
        id: 'tiledata-d2k',
        name: 'Special numbers (Dune 2000 TILEDATA.BIN)',
        extensions: ['bin'],
        fileNames: ['tiledata.bin'],
        sniff: sniffTileData,
        byNameAlone: false,
        companions: true,
        load: parserOf(() => import('./dune2000/tile-data')),
    },
    { id: 'speed-d2k', name: 'Speeds (Dune 2000 SPEED.BIN)', extensions: ['bin'], fileNames: ['speed.bin'], sniff: sniffSpeed, byNameAlone: false, load: parserOf(() => import('./dune2000/speed')) },
    {
        id: 'armour-d2k',
        name: 'Armor table (Dune 2000 ARMOUR.BIN)',
        extensions: ['bin'],
        fileNames: ['armour.bin'],
        sniff: sniffArmour,
        byNameAlone: false,
        load: parserOf(() => import('./dune2000/armour')),
    },
    {
        id: 'builexp-d2k',
        name: 'Building smoke and fire (Dune 2000 BUILEXP.BIN)',
        extensions: ['bin'],
        fileNames: ['builexp.bin'],
        sniff: sniffBuildingExplosions,
        byNameAlone: false,
        companions: true,
        load: parserOf(() => import('./dune2000/building-explosions')),
    },
    {
        id: 'circles-d2k',
        name: 'Sight circles (Dune 2000 CIRCLES.BIN)',
        extensions: ['bin'],
        fileNames: ['circles.bin'],
        sniff: sniffCircles,
        byNameAlone: false,
        load: parserOf(() => import('./dune2000/circles')),
    },
    // Known only by their names: nothing in their small numbers tells them from other bytes.
    {
        id: 'vars-d2k',
        name: 'Game variables (Dune 2000 VARS.BIN)',
        extensions: ['bin'],
        fileNames: ['vars.bin'],
        sniff: () => false,
        byNameAlone: false,
        load: parserOf(() => import('./dune2000/vars')),
    },
    {
        id: 'techpos-d2k',
        name: 'Starting units (Dune 2000 TECHPOS.BIN)',
        extensions: ['bin'],
        fileNames: ['techpos.bin'],
        sniff: () => false,
        byNameAlone: false,
        companions: true,
        load: parserOf(() => import('./dune2000/techpos')),
    },
    {
        id: 'house-colors-d2k',
        name: 'House colors (Dune 2000 COLOURS.BIN)',
        extensions: ['bin'],
        fileNames: ['colours.bin'],
        sniff: () => false,
        byNameAlone: false,
        load: parserOf(() => import('./dune2000/house-colors')),
    },
    {
        id: 'shading-d2k',
        name: 'Shading tables (Dune 2000 PALETTE.RES)',
        extensions: ['res'],
        fileNames: ['palette.res'],
        sniff: sniffPaletteRes,
        byNameAlone: false,
        companions: true,
        load: parserOf(() => import('./dune2000/shading-tables')),
    },
    { id: 'fpl-d2k', name: 'Font palette (Dune 2000 FONTCOL.FPL)', extensions: ['fpl'], sniff: () => false, load: parserOf(() => import('./dune2000/font-palette')) },
    { id: 'ui-colors-d2k', name: 'Menu colors (Dune 2000 COLOURS.UIB)', extensions: ['uib'], sniff: sniffUiColours, byNameAlone: false, load: parserOf(() => import('./dune2000/ui-colors')) },
    { id: 'menus-d2k', name: 'Menus (Dune 2000 MENUS.UIB)', extensions: ['uib'], sniff: sniffUiMenus, byNameAlone: false, load: parserOf(() => import('./dune2000/menus')) },
    {
        id: 'campaign-d2k',
        name: 'Campaign (Dune 2000 CAMPAIGN.UIB)',
        extensions: ['uib'],
        fileNames: ['campaign.uib'],
        sniff: sniffCampaign,
        byNameAlone: false,
        load: parserOf(() => import('./dune2000/campaign')),
    },
    // COLOURS.UIB, MENUS.UIB and CAMPAIGN.UIB are laid out otherwise: a .uib name alone doesn't make a string table.
    { id: 'uib', name: 'String table (Dune 2000 UIB)', extensions: ['uib'], sniff: sniffD2kStringTable, byNameAlone: false, load: parserOf(() => import('./dune2000/uib')) },
    { id: 'uil', name: 'Screen layout (Dune 2000 UIL)', extensions: ['uil'], sniff: sniffD2kLayout, byNameAlone: false, companions: true, load: parserOf(() => import('./dune2000/uil')) },
    // Eye of the Beholder. Its .DAT, .INF, .MAZ and .SAV are names other files go by too: only what's in them counts.
    { id: 'vcn-eob', name: 'Wall tiles (Eye of the Beholder VCN)', extensions: ['vcn', 'ecn'], sniff: sniffVcn, companions: true, load: parserOf(() => import('./eob/vcn')) },
    { id: 'vmp-eob', name: 'View of the dungeon (Eye of the Beholder VMP)', extensions: ['vmp', 'emp'], sniff: sniffVmp, companions: true, load: parserOf(() => import('./eob/vmp')) },
    { id: 'maz-eob', name: 'Maze (Eye of the Beholder MAZ)', extensions: ['maz'], sniff: sniffMaze, byNameAlone: false, companions: true, load: parserOf(() => import('./eob/maze')) },
    { id: 'inf-eob', name: 'Level (Eye of the Beholder INF)', extensions: ['inf', 'dro', 'elo'], sniff: sniffInf, byNameAlone: false, load: parserOf(() => import('./eob/inf')) },
    { id: 'dec-eob', name: 'Decorations (Eye of the Beholder DAT)', extensions: ['dat', 'dec'], sniff: sniffDecorations, byNameAlone: false, load: parserOf(() => import('./eob/decorations')) },
    { id: 'items-eob', name: 'Items (Eye of the Beholder ITEM.DAT)', extensions: ['dat'], fileNames: ['item.dat'], sniff: sniffItems, byNameAlone: false, load: parserOf(() => import('./eob/items')) },
    {
        id: 'item-types-eob',
        name: 'Item types (Eye of the Beholder ITEMTYPE.DAT)',
        extensions: ['dat'],
        fileNames: ['itemtype.dat'],
        sniff: sniffItemTypes,
        byNameAlone: false,
        load: parserOf(() => import('./eob/item-types')),
    },
    {
        id: 'save-eob',
        name: 'Saved game (Eye of the Beholder)',
        extensions: ['sav'],
        fileNames: ['eobdata.sav'],
        sniff: sniffSave,
        byNameAlone: false,
        companions: true,
        load: parserOf(() => import('./eob/save')),
    },
    {
        id: 'levels-eob',
        name: 'Levels as they stand (Eye of the Beholder LEVELS.TMP)',
        extensions: ['tmp'],
        fileNames: ['levels.tmp'],
        sniff: sniffLevelStates,
        byNameAlone: false,
        load: parserOf(() => import('./eob/levels')),
    },
    // Windows' own fonts are .fnt too, so for these the name alone says nothing.
    // Before the other fonts: its size and 128 offsets must fit the file.
    { id: 'fnt-eob', name: 'Font (Westwood v2: Eye of the Beholder)', extensions: ['fnt'], sniff: sniffEobFont, byNameAlone: false, load: parserOf(() => import('./eob/font')) },
    // Before Westwood's fonts, whose header can look like its: its 256 characters must end the file exactly.
    { id: 'fnt-d2k', name: 'Font (Dune 2000)', extensions: ['fnt'], sniff: sniffDune2000Font, byNameAlone: false, companions: true, load: parserOf(() => import('./dune2000/font')) },
    { id: 'fnt-ts', name: 'Font (1-bit: TS, RA2, Nox)', extensions: ['fnt'], sniff: sniffUnicodeFont, byNameAlone: false, load: parserOf(() => import('./westwood/font-ts')) },
    { id: 'icn-d2', name: 'Map tiles (Dune II ICN)', extensions: ['icn'], sniff: sniffIcnD2, load: parserOf(() => import('./westwood/icn-d2')) },
    { id: 'tiles', name: 'Tile set', extensions: ['tem', 'des', 'win', 'sno', 'int', 'jun', 'icn'], sniff: sniffTiles, load: parserOf(() => import('./westwood/tiles')) },
    // Coktel Vision's AdLib music is .adl too, so the name alone says nothing.
    { id: 'adl', name: 'AdLib music (Westwood ADL)', extensions: ['adl'], sniff: sniffAdl, sound: true, byNameAlone: false, load: parserOf(() => import('./westwood/adl')) },
    { id: 'wsa', name: 'Animation (WSA)', extensions: ['wsa'], sniff: sniffWsa, load: parserOf(() => import('./westwood/wsa')) },
    { id: 'fnt', name: 'Font', extensions: ['fnt'], sniff: sniffFont, byNameAlone: false, load: parserOf(() => import('./westwood/font')) },
    { id: 'jpeg', name: 'Picture (JPEG)', extensions: ['jpg', 'jpeg', 'jpe', 'jfif'], sniff: sniffJpeg, thumbnail: true, load: parserOf(() => import('./jpeg')) },
    {
        id: 'jpeg2000',
        name: 'Picture (JPEG 2000)',
        extensions: ['jp2', 'j2k', 'j2c', 'jpc', 'jpf', 'jpx', 'jpm', 'jph', 'jhc', 'mj2'],
        sniff: sniffJpeg2000,
        thumbnail: true,
        load: parserOf(() => import('./jpeg2000')),
    },
    { id: 'jbig2', name: 'Picture (JBIG2)', extensions: ['jb2', 'jbig2'], sniff: sniffJbig2, thumbnail: true, load: parserOf(() => import('./jbig2')) },
    { id: 'tiff', name: 'Picture (TIFF)', extensions: ['tif', 'tiff', 'dng', 'nef', 'cr2', 'arw', 'orf', 'pef', 'rw2'], sniff: sniffTiff, thumbnail: true, load: parserOf(() => import('./tiff')) },
    { id: 'gif', name: 'Picture (GIF)', extensions: ['gif'], sniff: sniffGif, thumbnail: true, load: parserOf(() => import('./gif')) },
    { id: 'bmp', name: 'Picture (BMP)', extensions: ['bmp', 'dib'], sniff: sniffBmp, thumbnail: true, load: parserOf(() => import('./bmp')) },
    // An .emz or .wmz is one of these compressed with gzip, and opens as that.
    { id: 'wmf', name: 'Windows metafile (WMF)', extensions: ['wmf', 'apm'], sniff: sniffWmf, thumbnail: true, load: parserOf(() => import('./metafile/wmf')) },
    { id: 'emf', name: 'Enhanced metafile (EMF)', extensions: ['emf'], sniff: sniffEmf, thumbnail: true, load: parserOf(() => import('./metafile/emf')) },
    // No signature at its start: told by a header that holds together and pixels that fit the file exactly (or TGA 2.0's footer).
    { id: 'tga', name: 'Picture (TGA)', extensions: ['tga', 'vda', 'icb', 'vst'], sniff: sniffTga, thumbnail: true, load: parserOf(() => import('./tga')) },
    { id: 'png', name: 'Picture (PNG)', extensions: ['png', 'apng'], sniff: sniffPng, thumbnail: true, load: parserOf(() => import('./png')) },
    { id: 'swf', name: 'Flash movie (SWF)', extensions: ['swf'], sniff: sniffSwf, load: parserOf(() => import('./swf')) },
    { id: 'sol', name: 'Flash shared object (.sol)', extensions: ['sol'], sniff: sniffSol, load: parserOf(() => import('./sol')) },
    {
        id: 'flv',
        name: 'Flash Video (FLV)',
        extensions: ['flv'],
        sniff: sniffFlv,
        // The decoders (WebAssembly) load with the parser.
        load: parserOf(() => import('./flv').then(async (m) => (await m.ready(), m))),
    },
    { id: 'sfnt', name: 'Font (TrueType, OpenType)', extensions: ['ttf', 'otf', 'ttc', 'otc'], sniff: sniffSfnt, load: parserOf(() => import('./font')) },
    // A PDF's embedded Type1C and CIDFontType0C fonts, and .cff files: CFF with no OpenType around it.
    // (pdf.js's own fonts are .pfb files with CFF in them.)
    { id: 'cff', name: 'Font (CFF)', extensions: ['cff'], alsoNamed: ['pfb'], sniff: sniffCff, load: parserOf(() => import('./font/cff-file')) },
    { id: 'type1', name: 'Font (Type 1)', extensions: ['pfb', 'pfa', 't1'], sniff: sniffType1, load: parserOf(() => import('./font/type1-file')) },
    { id: 'afm', name: 'Font metrics (AFM)', extensions: ['afm', 'amfm', 'acfm'], sniff: sniffAfm, load: parserOf(() => import('./font/afm')) },
    { id: 'pfm', name: 'Font metrics (PFM)', extensions: ['pfm'], sniff: sniffPfm, load: parserOf(() => import('./font/pfm')) },
    { id: 'pbj', name: 'Pixel Bender kernel (PBJ)', extensions: ['pbj'], sniff: sniffPbj, load: parserOf(() => import('./pbj')) },
    { id: 'mp3', name: 'Sound (MP3)', extensions: ['mp3', 'mp2'], sniff: sniffMp3, sound: true, load: parserOf(() => import('./mp3')) },
    // Windows 3's drivers are .drv too, so the name alone says nothing.
    { id: 'westwood-drv', name: 'Sound driver (Westwood DRV)', extensions: ['drv'], sniff: sniffDrv, byNameAlone: false, load: parserOf(() => import('./westwood/drv')) },
    { id: 'ail', name: 'Sound driver (Miles AIL 2)', extensions: ['adv'], sniff: sniffAil, load: parserOf(() => import('./ail')) },
    { id: 'sos', name: 'Sound drivers (HMI SOS)', extensions: ['386'], sniff: sniffSos, byNameAlone: false, load: parserOf(() => import('./sos')) },
    { id: 'pif', name: 'Program information file (PIF)', extensions: ['pif'], sniff: sniffPif, load: parserOf(() => import('./pif/index')) },
    { id: 'ani', name: 'Animated cursor (ANI)', extensions: ['ani'], sniff: sniffAni, load: parserOf(() => import('./ani')) },
    { id: 'avi', name: 'Video (AVI)', extensions: ['avi'], sniff: sniffAvi, load: parserOf(() => import('./avi')) },
    // Other games' archives are named .big too (Relic's Homeworld 2, “_ARCHIVE”): only the signature counts.
    { id: 'lnk', name: 'Windows shortcut (.lnk)', extensions: ['lnk'], sniff: sniffLnk, load: parserOf(() => import('./lnk')) },
    // Console discs are named .iso too (GameCube's aren't ISO 9660): only what's in it counts.
    { id: 'iso', name: 'Disc image (ISO 9660)', extensions: ['iso'], sniff: sniffIso, byNameAlone: false, load: parserOf(() => import('./iso')) },
    // Every game's own data is named .bin too: only the sync pattern tells one.
    {
        id: 'cd-raw',
        name: 'Raw CD image (BIN, IMG)',
        extensions: ['bin', 'img'],
        alsoNamed: ['iso', 'raw'],
        sniff: sniffCdRaw,
        byNameAlone: false,
        companions: true,
        load: parserOf(() => import('./cd-raw')),
    },
    { id: 'big', name: 'EA BIG archive (Generals, Red Alert 3)', extensions: ['big'], sniff: sniffBig, byNameAlone: false, load: parserOf(() => import('./big')) },
    // Under the name of what it holds: only its header tells it.
    { id: 'refpack', name: 'RefPack-packed file (EA)', extensions: ['refpack'], sniff: sniffRefPack, byNameAlone: false, wraps: true, load: parserOf(() => import('./refpack')) },
    { id: 'gzip', name: 'gzip-compressed file', extensions: ['gz', 'tgz', 'gzip'], sniff: (d) => d[0] === 0x1f && d[1] === 0x8b && d[2] === 8, load: parserOf(() => import('./gzip')) },
    { id: 'cab', name: 'Microsoft cabinet (CAB)', extensions: ['cab'], sniff: sniffCab, load: parserOf(() => import('./cab')) },
    { id: 'rtf', name: 'RTF document', extensions: ['rtf'], alsoNamed: ['doc', 'wri'], sniff: sniffRtf, load: parserOf(() => import('./rtf')) },
    // Word opens RTF under .doc, and readmes ship that way (Counterstrike's README.DOC is RTF): the name alone doesn't make a file a compound file.
    {
        id: 'cfb',
        name: 'Compound file (OLE: Word, Excel, Installer)',
        extensions: ['doc', 'dot', 'xls', 'xlt', 'ppt', 'pot', 'pps', 'msi', 'msp', 'mst', 'msg', 'mpp', 'vsd', 'pub'],
        alsoNamed: ['sav'],
        sniff: sniffCfb,
        byNameAlone: false,
        load: parserOf(() => import('./cfb')),
    },
    // Outlook's name for it is winmail.dat; other mail programs save it as ATT00001.dat, or .bin.
    {
        id: 'tnef',
        name: 'Outlook message wrapper (TNEF, winmail.dat)',
        extensions: ['tnef'],
        fileNames: ['winmail.dat'],
        alsoNamed: ['dat', 'bin'],
        sniff: sniffTnef,
        load: parserOf(() => import('./tnef')),
    },
    { id: 'ole-properties', name: 'Document properties (OLE property set)', extensions: ['bin'], sniff: () => false, byNameAlone: false, load: parserOf(() => import('./cfb/properties')) },
    { id: 'ole-stream', name: 'Document stream (OLE)', extensions: ['bin'], sniff: () => false, byNameAlone: false, partOf: true, load: parserOf(() => import('./cfb/stream')) },
    {
        id: 'xlsb-part',
        name: 'Part of an Excel binary workbook',
        extensions: ['bin'],
        sniff: () => false,
        byNameAlone: false,
        partOf: true,
        load: parserOf(() => import('./ooxml/excel-part')),
    },
    { id: 'vba-dir', name: 'Macro project directory (VBA dir stream)', extensions: ['bin'], sniff: () => false, byNameAlone: false, load: parserOf(() => import('./cfb/vba-dir')) },
    { id: 'rtpatch', name: 'RTPatch patch (RTP)', extensions: ['rtp'], sniff: sniffRtPatch, load: parserOf(() => import('./rtpatch')) },
    { id: 'winhelp', name: 'Windows Help file (HLP)', extensions: ['hlp', 'ann', 'gid', 'mvb'], sniff: sniffWinHelp, load: parserOf(() => import('./winhelp')) },
    { id: 'shg', name: 'Windows Help picture (SHG, MRB)', extensions: ['shg', 'mrb'], sniff: sniffShg, load: parserOf(() => import('./winhelp/shg')) },
    // What's built on ZIP is named as itself: a .docx or .jar is a ZIP, and isn't misnamed.
    {
        id: 'zip',
        name: 'ZIP archive (and Office’s .docx, .xlsx, .pptx)',
        extensions: [
            'zip',
            'jar',
            'docx',
            'xlsx',
            'pptx',
            'docm',
            'dotx',
            'dotm',
            'xlsm',
            'xltx',
            'xltm',
            'xlam',
            'xlsb',
            'pptm',
            'ppsx',
            'ppsm',
            'potx',
            'potm',
            'ppam',
            'thmx',
            'vsdx',
            'vsdm',
            'vssx',
            'vstx',
            'xps',
            'oxps',
            'odt',
            'ods',
            'odp',
            'epub',
            'apk',
            'xpi',
            'crx',
            'nupkg',
            'whl',
            'vsix',
            'ipa',
            'appx',
            'msix',
            'kmz',
            'osbx',
            '3mf',
            'pk3',
            'pk4',
        ],
        sniff: sniffZip,
        load: parserOf(() => import('./zip')),
    },
    // After ZIP, cabinets and the rest: a file that starts as one of those with a PDF a little way in is that first (a polyglot), with the PDF found after.
    { id: 'pdf', name: 'PDF document', extensions: ['pdf'], alsoNamed: ['ai'], sniff: sniffPdf, load: parserOf(() => import('./pdf')) },
    // Saved from a program's resources: it has no name of its own.
    { id: 'pkcs7', name: 'Signature (PKCS #7, Authenticode)', extensions: ['p7s', 'p7b', 'p7c', 'p7m', 'spc'], sniff: sniffPkcs7, load: parserOf(() => import('./pkcs7')) },
    { id: 'x509', name: 'Certificate (X.509)', extensions: ['cer', 'crt', 'der'], sniff: sniffCertificate, load: parserOf(() => import('./pkcs7')) },
    { id: 'res', name: 'Resource file (.res)', extensions: ['res'], sniff: sniffRes, load: parserOf(() => import('./res')) },
    { id: 'version', name: 'Version information (Windows resource)', extensions: ['bin'], sniff: sniffVersion, byNameAlone: false, load: parserOf(() => import('./version')) },
    // A program's resources with no signature of their own: read so only when the program they come from says that's what they are.
    { id: 'win-menu', name: 'Menu (Windows resource)', extensions: ['bin'], sniff: () => false, byNameAlone: false, load: parserOf(() => import('./resources/menu')) },
    { id: 'win-menu-16', name: 'Menu (16-bit Windows resource)', extensions: ['bin'], sniff: () => false, byNameAlone: false, load: parserOf(() => import('./resources/menu-16')) },
    { id: 'win-accelerators', name: 'Shortcut keys (Windows resource)', extensions: ['bin'], sniff: () => false, byNameAlone: false, load: parserOf(() => import('./resources/accelerators')) },
    {
        id: 'win-accelerators-16',
        name: 'Shortcut keys (16-bit Windows resource)',
        extensions: ['bin'],
        sniff: () => false,
        byNameAlone: false,
        load: parserOf(() => import('./resources/accelerators-16')),
    },
    { id: 'win-strings', name: 'String table (Windows resource)', extensions: ['bin'], sniff: () => false, byNameAlone: false, load: parserOf(() => import('./resources/strings')) },
    { id: 'win-strings-16', name: 'String table (16-bit Windows resource)', extensions: ['bin'], sniff: () => false, byNameAlone: false, load: parserOf(() => import('./resources/strings-16')) },
    { id: 'win-messages', name: 'Message table (Windows resource)', extensions: ['bin'], sniff: () => false, byNameAlone: false, load: parserOf(() => import('./resources/messages')) },
    { id: 'win-dialog-16', name: 'Dialog (16-bit Windows resource)', extensions: ['bin'], sniff: () => false, byNameAlone: false, load: parserOf(() => import('./resources/dialog')) },
    // Programs of every kind are named .exe and .dll, so the name alone says nothing.
    {
        id: 'pe',
        name: 'Windows program or library (PE)',
        extensions: ['exe', 'dll', 'sys', 'ocx', 'cpl', 'scr', 'drv', 'efi', 'mui', 'ax', 'acm', 'tsp', 'ime'],
        sniff: sniffPe,
        byNameAlone: false,
        load: parserOf(() => import('./pe')),
    },
    {
        id: 'ne',
        name: '16-bit Windows module (NE)',
        extensions: ['exe', 'dll', 'drv', 'fon', 'icl', 'mod', 'cpl', 'scr'],
        sniff: sniffNe,
        byNameAlone: false,
        load: parserOf(() => import('./ne')),
    },
    // A plain DOS program: the MZ header and nothing newer where 0x3C points (Windows and OS/2 programs start with an MZ header too).
    {
        id: 'le',
        name: 'Linear Executable (LE, LX): DOS/4GW programs, Windows drivers, OS/2',
        extensions: ['exe', 'vxd', '386', 'dll'],
        sniff: sniffLe,
        byNameAlone: false,
        load: parserOf(() => import('./le')),
    },
    { id: 'dos16m', name: 'DOS extender module (DOS/16M)', extensions: ['exp'], sniff: sniffDos16mModule, load: parserOf(() => import('./dos16m-module')) },
    { id: 'mz', name: 'DOS program (MZ)', extensions: ['exe', 'com', 'ovl'], sniff: sniffMz, byNameAlone: false, load: parserOf(() => import('./mz')) },
    { id: 'voc', name: 'Sound (VOC)', extensions: ['voc'], sniff: sniffVoc, sound: true, load: parserOf(() => import('./voc')) },
    { id: 'ogg', name: 'Sound or video (Ogg)', extensions: ['ogg', 'oga', 'ogv', 'ogx', 'opus', 'spx'], sniff: sniffOgg, sound: true, load: parserOf(() => import('./ogg')) },
    { id: 'pcx', name: 'Picture (PCX)', extensions: ['pcx'], sniff: sniffPcx, thumbnail: true, load: parserOf(() => import('./pcx')) },
    { id: 'vqp', name: 'Palette blending tables (VQP)', extensions: ['vqp'], sniff: sniffVqp, load: parserOf(() => import('./westwood/vqp')) },
    { id: 'chunks', name: 'Petroglyph chunk file', extensions: ['bui', 'cfx', 'bfd', 'gtl', 'gpd', 'cpd', 'sob', 'chunks'], sniff: sniffChunkFile, load: parserOf(() => import('./chunks')) },
    { id: 'xcc-names', name: 'File names (XCC)', extensions: ['dat'], sniff: sniffXccDatabase, byNameAlone: false, load: parserOf(() => import('./mix/database')) },
    { id: 'midi', name: 'Music (MIDI)', extensions: ['mid', 'midi', 'smf'], sniff: sniffMidi, sound: true, load: parserOf(() => import('./midi/midi')) },
    { id: 'xmi', name: 'Music (XMIDI)', extensions: ['xmi', 'c55', 'pcs', 'tan'], sniff: sniffXmi, sound: true, load: parserOf(() => import('./westwood/xmi')) },
    { id: 'emc', name: 'Script (Dune II EMC)', extensions: ['emc'], sniff: sniffEmc, load: parserOf(() => import('./westwood/emc')) },
    { id: 'dune2-credits', name: 'Credits (Dune II)', extensions: ['eng', 'fre', 'ger'], sniff: sniffDuneCredits, load: parserOf(() => import('./westwood/dune2-credits')) },
    { id: 'mentat', name: 'Mentat encyclopedia (Dune II)', extensions: ['eng', 'fre', 'ger', 'ita', 'spa'], sniff: sniffMentat, load: parserOf(() => import('./westwood/mentat')) },
    { id: 'strings', name: 'String table', extensions: ['eng', 'ger', 'fre', 'ita', 'spa'], sniff: sniffStrings, load: parserOf(() => import('./westwood/strings')) },
    { id: 'lut', name: 'Chronal vortex frame (RA)', extensions: ['lut'], sniff: sniffVortex, load: parserOf(() => import('./westwood/lut')) },
    // 256 bytes of anything: there's nothing to recognize it by but its name.
    { id: 'gray-remap', name: 'Color remap table (Dune II TBL)', extensions: ['tbl'], sniff: () => false, companions: true, load: parserOf(() => import('./westwood/gray-remap')) },
    { id: 'mrf', name: 'Color remap tables', extensions: ['mrf'], sniff: () => false, load: parserOf(() => import('./westwood/mrf')) },
    { id: 'blend-table', name: 'Palette blending table (TD)', extensions: ['pal'], sniff: sniffBlendTable, byNameAlone: false, load: parserOf(() => import('./westwood/blend-table')) },
    { id: 'jasc-pal', name: 'Palette (JASC, Paint Shop Pro)', extensions: ['pal'], sniff: sniffJascPalette, load: parserOf(() => import('./jasc-pal')) },
    { id: 'pal', name: 'Palette', extensions: ['pal'], sniff: sniffPal, load: parserOf(() => import('./westwood/pal')) },
    // Dune 2000's missions are .map too, so the name alone says nothing.
    { id: 'icon-map', name: 'Map tile groups (Dune II ICON.MAP)', extensions: ['map'], sniff: sniffIconMap, byNameAlone: false, companions: true, load: parserOf(() => import('./westwood/icon-map')) },
    { id: 'map-d2k', name: 'Map (Dune 2000)', extensions: ['map'], sniff: sniffDune2000Map, byNameAlone: false, companions: true, load: parserOf(() => import('./dune2000/map')) },
    // Settings files are .cfg in many games, so the name alone says nothing; both of Dune II's are read by one parser.
    { id: 'dune2-cfg', name: 'Settings (Dune II DUNE.CFG)', extensions: ['cfg'], sniff: sniffDuneCfg, byNameAlone: false, load: parserOf(() => import('./westwood/dune2-cfg')) },
    { id: 'dune2-options', name: 'Game options (Dune II OPTIONS.CFG)', extensions: ['cfg'], sniff: sniffDuneOptions, byNameAlone: false, load: parserOf(() => import('./westwood/dune2-cfg')) },
    { id: 'map-td', name: 'Map terrain (TD)', extensions: ['bin'], sniff: sniffMapTd, byNameAlone: false, companions: true, load: parserOf(() => import('./westwood/map-td')) },
    {
        id: 'recording-td',
        name: 'Recorded game (TD)',
        extensions: ['bin'],
        sniff: sniffTdRecording,
        byNameAlone: false,
        load: parserOf(() => import('./westwood/recording-td')),
    },
    { id: 'cue', name: 'Cue sheet (CUE)', extensions: ['cue'], sniff: sniffCue, companions: true, load: parserOf(() => import('./cue')) },
    { id: 'ini', name: 'Settings (INI)', extensions: ['ini'], sniff: sniffIni, companions: true, load: parserOf(() => import('./ini')) },
    { id: 'text', name: 'Text', extensions: ['txt', 'ini', 'eng', 'ger', 'fre', 'xml'], sniff: sniffText, load: parserOf(() => import('./text')) },
    // Any text is Markdown, or a table of one column, so it's only taken for one by its name: after plain text, which has the rest.
    { id: 'markdown', name: 'Markdown document', extensions: ['md', 'markdown', 'mdown', 'mkd', 'mdx'], sniff: sniffText, load: parserOf(() => import('./markdown')) },
    { id: 'csv', name: 'Table as text (CSV, TSV)', extensions: ['csv', 'tsv'], sniff: sniffText, load: parserOf(() => import('./csv')) },
];

export const RAW: FormatDescriptor = { id: 'raw', name: 'Unrecognized', extensions: ['bin'], sniff: () => true, load: parserOf(() => import('./raw')) };

/** The default extension to save a file of this format under. */
export function extensionOf(format: FormatDescriptor): string {
    return format.extensions[0];
}

/** The file name without its folders, in lower case: what `fileNames` are matched against. */
export function baseName(name: string | null): string | null {
    return name ? name.replace(/^.*[\\/]/, '').toLowerCase() : null;
}

/** Whether the name is one of the format's: its extension, or a whole name it goes by. */
export function namedFor(format: FormatDescriptor, name: string | null): boolean {
    const ext = extension(name);
    return (ext !== null && format.extensions.includes(ext)) || namedByFile(format, name);
}

/** Whether it's one of the whole names the format goes by: enough on its own, unlike a shared extension. */
export function namedByFile(format: FormatDescriptor, name: string | null): boolean {
    const base = baseName(name);
    return base !== null && !!format.fileNames?.includes(base);
}

export function extension(name: string | null): string | null {
    const match = name?.match(/\.([^./\\]+)$/);
    return match ? match[1].toLowerCase() : null;
}

/**
 * Picks a format by content, using the name to choose between formats that
 * both match (or when none do).
 */
export function detect(data: Uint8Array, name: string | null): FormatDescriptor {
    const byName = (f: FormatDescriptor) => namedFor(f, name);
    const sniffed = FORMATS.filter((f) => {
        try {
            return f.sniff(data);
        } catch {
            return false;
        }
    });
    return sniffed.find(byName) ?? sniffed[0] ?? FORMATS.find((f) => namedByFile(f, name)) ?? FORMATS.find((f) => f.byNameAlone !== false && byName(f)) ?? RAW;
}
