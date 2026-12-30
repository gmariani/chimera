/**
 * The names of 5,207 of Tiberian Sun's and Firestorm's files, by extension: the speech, menu pictures, voxel models and
 * others no INI in the game names, so they can't be learned from its archives.
 *
 * The list is TibSun Editor's crates/ts-formats/data/ts_known_names.txt (https://github.com/stxrdust999/tibsun_editor,
 * December 2026), which says it was extracted from XCC by Olaf van der Spek (https://github.com/OlafvdSpek/xcc, GPL 3).
 * Changed here: grouped by extension, in lower case, without "local mix database.dat" (names.ts has it). Its notice:
 *
 *   Copyright 2026 TibSun Editor Contributors
 *
 *   Licensed under the Apache License, Version 2.0 (the "License");
 *   you may not use this file except in compliance with the License.
 *   You may obtain a copy of the License at
 *
 *       http://www.apache.org/licenses/LICENSE-2.0
 *
 *   Unless required by applicable law or agreed to in writing, software
 *   distributed under the License is distributed on an "AS IS" BASIS,
 *   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *   See the License for the specific language governing permissions and
 *   limitations under the License.
 */
const NAMES: Record<string, string> = {
    aud: `
        00-i008 00-i012 00-i014 00-i016 00-i018 00-i020 00-i022 00-i024 00-i026 00-i028 00-i032 00-i034 00-i038 00-i040 00-i042 00-i044 00-i056 00-i058 00-i060 00-i062 00-i064
        00-i068 00-i070 00-i074 00-i076 00-i078 00-i080 00-i082 00-i090 00-i100 00-i102 00-i104 00-i106 00-i118 00-i122 00-i124 00-i126 00-i128 00-i130 00-i132 00-i134 00-i150
        00-i152 00-i154 00-i156 00-i158 00-i162 00-i170 00-i172 00-i174 00-i176 00-i178 00-i180 00-i194 00-i196 00-i198 00-i200 00-i208 00-i210 00-i216 00-i218 00-i220 00-i226
        00-i228 00-i230 00-i232 00-i252 00-i268 00-i284 00-i286 00-i288 00-i290 00-i304 00-i306 00-i308 00-i310 00-i312 00-i314 00-i316 00-i318 00-i344 00-i346 00-i348 00-i352
        00-i356 00-i360 00-i370 00-i372 00-i374 00-i376 00-i500 00-i502 00-i504 00-i506 00-n000 00-n002 00-n004 00-n006 00-n018 00-n020 00-n022 00-n024 00-n032 00-n034 00-n040
        00-n042 00-n044 00-n052 00-n054 00-n055 00-n056 00-n058 00-n059 00-n068 00-n070 00-n072 00-n074 00-n075 00-n084 00-n086 00-n088 00-n096 00-n098 00-n112 00-n114 00-n128
        00-n130 00-n132 00-n134 00-n136 00-n138 00-n140 00-n142 00-n156 00-n158 00-n160 00-n162 00-n166 00-n168 00-n180 00-n182 00-n188 00-n190 00-n192 00-n206 00-n208 00-n210
        00-n236 00-n238 00-n239 00-n240 00-n241 00-n243 00-n245 00-n247 00-n248 00-n249 00-n250 00-n251 00-n252 00-n254 00-n255 00-n400 00-n402 00-n404 00-n406 00-n408 00-n410
        00-n412 00-n414 00-n416 00-n418 00-n420 00-n422 00-n424 00-n426 00-n428 00-n430 00-n432 00-n434 00-n436 00-n438 00-n440 00-n442 00-n444 00-n446 00-n448 00-n450 00-n452
        00-n454 00-n456 00-n458 00-n460 00-n462 00-n464 00-n466 00-n468 00-n470 00-n472 00-n474 00-n478 00-n479 00-n480 00-n482 00-n484 00-n486 00-n488 00-n490 00-n492 00-n494
        00-n496 00-n498 00-n500 00-n502 00-n504 00-n506 00-n508 00-n510 01-i342 01-i350 01-i352 01-i356 01-i360 01-i362 01-i364 01-i366 01-i368 01-i378 01-n000 01-n002 01-n004
        01-n005 01-n006 01-n007 01-n008 01-n009 01-n010 01-n011 01-n020 01-n022 01-n024 01-n026 01-n027 01-n032 01-n034 01-n036 01-n038 01-n040 01-n054 01-n055 01-n064 01-n066
        01-n068 01-n070 01-n072 01-n074 01-n076 01-n086 01-n088 01-n090 01-n100 01-n102 01-n114 01-n116 01-n128 01-n130 01-n132 01-n134 01-n136 01-n144 01-n156 01-n158 01-n160
        01-n162 01-n164 01-n174 01-n176 01-n178 01-n180 01-n192 01-n194 01-n196 01-n208 01-n210 01-n212 01-n227 01-n228 01-n229 01-n230 01-n231 01-n232 01-n233 01-n234 01-n256
        01-n258 01-n260 01-n262 01-n264 01-n266 01-n268 01-n270 01-n284 01-n286 01-n320 01-n322 01-n324 01-n326 01-n328 01-n330 01-n400 01-n402 01-n404 01-n406 01-n408 01-n410
        01-n412 01-n414 01-n416 01-n418 01-n420 01-n422 01-n424 01-n426 01-n428 01-n430 01-n432 01-n434 01-n436 01-n438 01-n440 01-n442 01-n444 01-n446 01-n448 01-n450 01-n452
        01-n462 01-n468 01-n470 01-n472 01-n474 01-n476 01-n478 01-n900 01-n901 09-i000 09-i002 09-i004 09-i006 10-i000 10-i002 10-i004 10-i006 10-i016 10-i020 10-i022 10-i024
        10-i026 10-i028 10-i030 10-n032 10-n034 10-n036 10-n038 10-n040 10-n042 10-n044 10-n046 11-i000 11-i002 11-i004 11-i006 11-i008 11-i010 11-i012 11-i014 11-i016 11-i018
        12-i000 12-i002 12-i004 12-i006 12-i008 12-i010 12-i012 12-i014 12-i016 120mmf 120mmx9 13-i000 13-i002 13-i004 13-i006 13-i008 13-i010 13-i012 13-i014 13-i016 13-i018
        13-i020 14-i000 14-i002 14-i004 14-i008 14-i010 14-i012 14-i014 14-i016 15-i000 15-i002 15-i004 15-i006 15-i008 15-i010 15-i012 15-i014 15-i016 15-i018 15-i020 15-i022
        15-i024 15-i026 15-i032 15-i038 15-i040 15-i042 15-i044 15-i046 15-i048 15-i050 15-i058 15-i060 15-i064 19-i000 19-i002 19-i006 19-i010 19-i016 19-i018 19-n100 19-n102
        20-i000 20-i004 20-i006 20-i008 20-i010 20-i012 20-i016 20-i018 20-i020 21-i000 21-i002 21-i004 21-i010 21-i012 21-i016 21-i022 22-i000 22-i002 22-i006 22-i008 22-i010
        22-i012 22-i014 22-i016 22-i018 22-i020 22-n100 22-n102 22-n104 22-n106 22-n108 22-n110 22-n112 22-n114 22-n116 22-n118 22-n120 23-i000 23-i002 23-i004 23-i006 23-i008
        23-i010 23-i012 23-i014 23-i016 23-i018 23-i020 23-i022 24-i000 24-i002 24-i004 24-i006 24-i008 24-i010 24-i012 24-i014 24-i016 24-i018 24-i020 24-i022 24-i024 25-i000
        25-i002 25-i004 25-i006 25-i012 25-i014 25-i016 25-i018 25-i022 25-i024 25-i026 27-i002 30-i000 30-i002 30-i004 30-i006 30-i014 30-i016 30-i018 30-i022 30-i030 30-i034
        30-i036 32-i000 32-i002 32-i004 32-i006 32-i008 33-n000 33-n002 33-n004 33-n008 33-n010 33-n012 33-n014 33-n020 33-n022 33-n024 35-n000 35-n002 35-n004 35-n008 35-n010
        35-n012 35-n014 36-n000 36-n002 36-n004 36-n008 37-n000 37-n002 38-n000 38-n002 38-n004 38-n006 38-n008 38-n010 38-n012 38-n014 38-n016 38-n018 38-n020 38-n022 38-n024
        38-n026 38-n028 38-n100 38-n102 38-n104 38-n106 38-n108 38-n110 38-n112 38-n114 38-n116 38-n118 38-n120 38-n122 38-n124 38-n126 38-n128 38-n130 38-n132 38-n134 38-n136
        38-n138 38-n140 38-n142 38-n144 38-n146 38-n148 38-n150 38-n152 38-n154 38-n156 39-n000 40-n000 41-n000 41-n002 41-n004 41-n006 42-i000 42-i002 42-i004 42-i006 42-i008
        42-i010 42-i012 42-i266 43-n000 44-n000 47-n000 52-n000 52-n002 52-n004 53-i000 53-i002 53-i004 53-i006 53-i008 53-i010 53-i012 53-i102 53-i104 53-i106 53-i108 53-i110
        53-i112 54-n000 54-n002 54-n004 54-n006 54-n008 54-n010 54-n012 54-n014 54-n016 54-n018 54-n020 54-n022 54-n024 54-n026 54-n028 54-n030 55-n000 55-n002 55-n004 55-n006
        55-n008 55-n010 55-n012 55-n014 55-n016 55-n018 55-n020 55-n022 55-n024 55-n026 55-n028 55-n030 55-n032 55-n034 55-n036 55-n038 55-n040 55-n042 55-n044 56-n000 56-n002
        56-n004 56-n006 56-n008 56-n010 56-n012 56-n014 56-n016 56-n018 56-n020 57-n100 57-n102 57-n104 57-n106 57-n108 57-n110 57-n112 57-n114 57-n116 57-n118 57-n120 57-n122
        57-n124 58-n100 58-n102 58-n104 58-n106 58-n108 58-n110 58-n112 58-n114 58-n116 58-n118 58-n120 58-n122 58-n124 58-n126 58-n128 58-n130 58-n132 58-n134 58-n136 58-n138
        58-n140 58-n142 59-n100 59-n102 59-n104 60-n100 60-n102 60-n104 60-n106 60-n108 60-n110 60-n112 60-n114 60-n116 61-n000 61-n002 61-n004 61-n006 61-n008 61-n010 61-n012
        62-n000 62-n002 62-n004 62-n006 62-n008 62-n010 62-n012 64-i965 67-n100 67-n102 67-n104 67-n106 67-n108 68-n100 68-n102 68-n104 68-n106 68-n108 68-n110 69-n100 69-n102
        69-n104 69-n106 69-n108 69-n110 70-n000 70-n002 70-n004 70-n006 70-n008 70-n010 70-n012 70-n014 70-n016 70-n018 71-n000 71-n100 71-n102 71-n104 71-n106 71-n108 71-n110
        71-n112 71-n114 71-n116 71-n118 71-n120 71-n122 71-n124 71-n126 71-n128 71-n130 71-n132 71-n134 71-n136 92-i269 99-n454 99-n456 99-n458 99-n460 99-n464 99-n466 approach
        bargraph bestbox bigggun1 bleep1 blip boop button cashturn chaingn1 choice1 circuit clicky1 cloak5 commup1 corefir1 coreup1 creddwn1 credup1 crmble2 cygun1 dedgirl1
        dedgirl2 dedgirl3 dedgirl4 dedman1 dedman2 dedman3 dedman4 dedman5 dedman6 defense dmachine dropdwn1 dropup1 dsaping1 duskhour efficien electro1 elusive emblem expdirt1
        expnew01 expnew02 expnew03 expnew04 expnew05 expnew06 expnew07 expnew08 expnew09 expnew10 expnew11 expnew12 expnew13 expnew14 expnew15 expnew16 expnew17 expnew18 expnew19
        facbld1 fiend1 fiend2 fireweb1 firstrm1 flamtnk1 floatk1 floatmov flotmov2 flotmov3 flotmov4 flurry fsmap fsmenu gamefrm1 gatedwn1 gateup1 gauge gaugeend gdi-01 gdi-02
        gdi-03a gdi-03b gdi-04 gdi-05a gdi-05b gdi-06a gdi-06b gdi-07 gdi-08 gdi-09a gdi-09b gdi-09c gdi-09d gdi-10a gdi-10b gdi-11 gdi-12 gdiclose gdiopen glnch4 gloom gostgun1
        gsweep gun18 hacker healer1 heroism hovrmis1 hunter2 icbm1 icecrak1 icecrak2 icecrak3 infgun3 infiltra infrared intro ion1 ionstorm jugger1 jumpjet1 klax1 kmachine lastur1
        limpbom1 limpc3 limpc4 limpq3 limpq4 linkup lonetrop madrap maps message1 meteor1 meteor2 methit1 misl1 mobemp1 msg1 mutants nod-01 nod-02 nod-03a nod-03b nod-04a nod-04b
        nod-05 nod-06a nod-06b nod-06c nod-07 nod-07a nod-07b nod-08 nod-09a nod-09b nod-10 nod-11 nod-12a nod-12b nod nodcrush notify nsweep obelcor3 obelmod1 obelpowr obelray1
        options orcadwn1 orcamis1 orcaup1 pharotek place2 plsecan2 radardn1 railuse5 rainnite redsky repair11 rketinf1 samshot1 sandbag1 scold8 scoldsfx score scout scrin5b
        silencer slavesys slideout slvkgun1 sonic4 spiddie1 squish6 squishy2 ssplash1 ssplash2 ssplash3 storm subdril1 text1 text2 text3 timebomb tsgun4 type usertype valves1b
        vicer1 whatlurk wipe wrong1`,
    bmp: `
        cursor hdline01 hdline02 hdline03 hdline04 hdline05 hdline06 hdline07 hdline08 hdline09 hdline10 screen01 screen02 screen03 screen04 screen05 screen06 screen09`,
    fnt: `
        12metfnt 6point 8point editfnt grad6fnt kia6pt`,
    hva: `
        1tnk 1tnkbarl 1tnktur 2tnk 2tnkbarl 2tnktur 3tnk 3tnkbarl 3tnktur 4tnk 4tnkbarl 4tnktur 87v3barl apache apachebarl apachetur apc apcw art2 art2barl art2tur arty artybarl
        axle bggy bike bus car cargocar djuggbar dpod dpodbarl dpodtur dshp dshpbarl dshptur ftnk gastank h18tur harv heli hind hmec horv hvr hvrbarl hvrtur icbm jeep jeeptur laser
        lpst m113 m113tur m_emp mcv misl mislchem mislmlti mislorca mislsam mlrs mlrstur mmchbarl mmchtur mnly monocar monoeng mrj mrjtur mtrb mtrs mtrt mwar_nod orca orcab
        orcatran pick piece probe pulscan repair sapc scrin sgen sonic sonicbarl sonictur stnk subtank tire tran trnsport truck2 trucka truckb truk ttnk ttnkbarl ttnktur utnk weed
        wini`,
    inf: `
        se2kmix`,
    ini: `
        ai aifs art artfs battle battlefs day dusk firestrm ion key keyboard mapsel mapsel01 mission mission1 morning newmenu night rule01 rule1 rules rules01 rules1 snow sound
        sound01 temperat theme theme01 tmcj4f tutorial wdtchoice wdthist wdtmap`,
    map: `
        1ice6 1lworld7 2temp7 3tweak10 access arivruns caseycan cityscap cliffsin desolar drawbrid duel float forestfr fsgdi01 fsgdi02 fsgdi03 fsgdi04 fsgdi05 fsgdi06 fsgdi07
        fsgdi08 fsgdi09 fsnod01 fsnod02 fsnod03 fsnod04 fsnod05 fsnod06 fsnod07 fsnod08 fsnod09 g_canyon g_knoll gdi10a gdi10b gdi11a gdi12a gdi1a gdi2a gdi3a gdi3b gdi4a gdi5a
        gdi5b gdi5c gdi6a gdi6b gdi7a gdi8a gdi9a gdi9b gdi9c gdi9d hextreme icecliff icemust mutants narrow nod10a nod11a nod12a nod12b nod1a nod2a nod3a nod3b nod4a nod4b nod5a
        nod6a nod6b nod6c nod7a nod7b nod8a nod9a nod9b pentagrm permfrst pitplats pockets rivrrad4 seismic sinkhole springs storms strmyvly sup_bh_r t_garden tactical terrace
        tiers tread_l tunnel xcapades`,
    mix: `
        cache conquer e01sc01 e01sc02 e01vox01 e01vox02 ecache01 gmenu isosnow isotemp local sidec01 sidec02 sidenc01 sidenc02 sno snow sounds sounds01 speech01 speech02 tem
        temperat`,
    pal: `
        anim cameo dropship font fullfnt3 gditarget isosno isotem light mapsel mousepal msovrly nodtarget palette shapes sidebar sidefnt3 snow temperat unitsno unittem waypoint`,
    pcx: `
        amerclick1 arrow_dd arrow_du arrow_ud arrow_uu b01nc-h b01nc b02lm-g b02lm-h b02lm b03l-h b03l b04i-h b04i b05sm-h b05sm b06s-h b06s b07wdt-h b07wdt b08o-h b08o b09b-h b09b
        b10e-h b10e b12e-h b12e bar_ll bar_lr bar_ul bar_ur bde_li24 bde_li30 bde_mi24 bde_mi30 bde_ri24 bde_ri30 bits_a bits_i bst_chkd bst_chkg bst_uchk bst_uckg bud_li24
        bud_li30 bud_mi24 bud_mi30 bud_ri24 bud_ri30 bue_li24 bue_li30 bue_mi24 bue_mi30 bue_ri24 bue_ri30 bwdt bwdth cback ccd_i cce_i cfirstr cfirstrh choice1 ctibsun ctibsunh
        cud_i cue_i dbak6440 dlgsysa dlgsysi dnarrow dnarrowp dnarrowr euroclick1 fstback gdic gdich gdiclk01 gdiclk02 gdiclk03 gdiclk04 gdiclk05 gdii gdimap01 gdimap02 gdimap03
        gdimap04 gdimap05 leftbar load400a load400b load400c load400d load480a load480b load480c load480d load600a load600b load600c load600d loading mpscore nodc nodch nodclk01
        nodclk02 nodclk03 nodclk04 nodclk05 nodi nodmap01 nodmap02 nodmap03 nodmap04 nodmap05 rightbar sb_psh_d sb_psh_u sb_rel_d sb_rel_u sbgripb sbgripm sbgript score tab_fbl
        tab_fbm tab_fbr tab_fml tab_fmr tab_ftl tab_ftm tab_ftr tab_tld tab_tlu tab_tmd tab_tmu tab_trd tab_tru tb01nc-h tb01nc tb02lm-g tb02lm-h tb02lm tb03l-h tb03l tb04i-h tb04i
        tb05sm-h tb05sm tb06s-h tb06s tb07o-h tb07o tb08b-h tb08b tb09e-h tb09e tb10isp-h tb10isp title trakgrip trofl trofm trofr tstback uparrow uparrowp uparrowr wdtfc wodact
        wodban wodclan woddcon wodfgame wodfind wodhelp wodkick wodleave wodopt wodref wodsqlch wodtrny wolacpt wolclan wolhost woloper wolpriv wolsqlch woltrny woluser wolvoice
        wouact wouban wouclan woudcon woufgame woufind wouhelp woukick wouleave wouopt wouref wousqlch woutrny`,
    pkt: `
        missions multi01`,
    shp: `
        120mm 1pres 2pres 3pres 4pres 50cal 6pres aban01 aban02 aban03 aban04 aban05 aban06 aban07 aban08 aban09 aban10 aban11 aban12 aban13 aban14 aban15 aban16 aban17 aban18
        addon alphatst ammo01 apchicon apcicon apwricon armor arrow artyicon barb batricon bboard01 bboard02 bboard03 bboard04 bboard05 bboard06 bboard07 bboard08 bboard09 bboard10
        bboard11 bboard12 bboard13 bboard14 bboard15 bboard16 beacon best01 best02 bggyicon bigfont bomb brrkicon brwflash brwsopen btn-mins btn-plus buildngz burn-l burn-m burn-s
        button c_kodiak c_shadow ca0001 ca0002 ca0003 ca0004 ca0005 ca0006 ca0007 ca0008 ca0009 ca0010 ca0011 ca0012 ca0013 ca0014 ca0015 ca0016 ca0017 ca0018 ca0019 ca0020 ca0021
        caaray caaray_a caaray_b caaray_c caaray_d caarmr caarmr_a cabhut cacrsh01 cacrsh02 cacrsh03 cacrsh04 cacrsh05 cadam cadam_a cadam_b cahosp cahosp_a canister capyr01
        capyr02 capyr03 caryland casu01 casu02 cavega cellsel chamicon chamspy chemicon chemisle city01 city02 city03 city04 city05 city06 city07 city08 city09 city10 city11 city12
        city13 city14 city15 city16 city17 city18 city19 city20 city21 city22 civ1 civ2 civ3 clckicon cldrngl1 cldrngl2 cldrngmd cldrngsm cloak cloud1 cloud1d cloud2 cloud2d
        compass core core_a core_b core_c coremk crat01 crat02 crat03 crat04 crat0a crat0b crat0c crryicon ct0001 ct0002 ct0003 ct0004 ct0005 ct0006 ct0007 ct0008 ct0009 ct0010
        ct0011 ct0012 ct0013 ct0014 ct0015 ct0016 ct0017 ct0018 ct0019 ct0020 ct0021 ctaray ctaray_a ctaray_b ctaray_c ctaray_d ctarmr ctarmr_a ctbhut ctcrsh01 ctcrsh02 ctcrsh03
        ctcrsh04 ctcrsh05 ctdam ctdam_a ctdam_b ctech cthosp cthosp_a ctpyr01 ctpyr02 ctpyr03 ctvega curr01 cybcicon cybiicon cyborg cyc2 cycl cyclicon d darken dbris10lg dbris10sm
        dbris1lg dbris1sm dbris2lg dbris2sm dbris3lg dbris3sm dbris4lg dbris4sm dbris5lg dbris5sm dbris6lg dbris6sm dbris7lg dbris7sm dbris8lg dbris8sm dbris9lg dbris9sm dbrs10lg
        dbrs10sm death_a death_b death_c death_d death_e death_f defd defd_exp defdmk defender detnicon dgreen1 dgreen2 dgreen3 dgreen4 dig dirtexpl discus djugg djugg_a djuggmk
        dlimp_a dlimpet dlimpmk doggie downbtn downbtn2 dragon drop0001 drop0002 drop0003 dropdown dropexp dropland droppod droppod2 droppody droppody2 dropup drum01 drum02 e1
        e1icon e2 e2icon e3 e4 e4icon e5 e_enhn ebtn-dn ebtn-up efic01 elcad electro emp_fx01 empicon engineer engnicon exitopen explolrg explomed explosml extendb extndl01
        extndl02 facticon fenc fire1 fire2 fire3 fire4 firepowr fixicon flagfly flak flameall flameguy flamthro floater focus fog fsair fsdicon fsgrnd fsidle fspicon fstdicon
        fullfnt3 gaarty gaartymk gacnst gacnst_a gacnst_b gacnst_c gacnst_d gacnstmk gactwr gactwr_a gactwr_b gactwr_c gactwr_d gactwrmk gadept gadept_a gadept_b gadept_c gadept_d
        gadeptbb gadeptmk gadpsa gadpsa_a gadpsamk gadrop gadrop_a gadrop_b gadropmk gafdsf gafire gafire_a gafire_b gafire_c gafiremk gafsdf gafsdf_a gagate_a gagate_b gagateza
        gagatezb gagreen gahpad gahpad_a gahpadbb gahpadmk gaicbm gaicbm_a gaicbmmk gakodk gakodk_a gakodk_b gakodk_c galite gaoldcc1 gaoldcc2 gaoldcc3 gaoldcc4 gaoldcc5 gaoldcc6
        gap gapave gapile gapile_a gapile_b gapile_c gapilemk gaplug gaplug_a gaplug_b gaplug_c gaplug_d gaplug_e gaplug_f gaplugmk gapmake gapowr gapowr_a gapowr_b gapowrmk garadr
        garadr_a garadrmk gasand gasilo gasilo_a gasilo_b gasilomk gaslrgmk gaspot gaspot_a gaspotmk gat2icon gatech gatech_a gatechmk gateicon gatick gatickmk gawall gaweap
        gaweap_1 gaweap_2 gaweap_a gaweap_b gaweap_c gaweap_d gaweapbb gaweapmk gbayicon gclock2 gditarget2 gghunt ghost globe gosticon gtarty gtartymk gtcnst gtcnst_a gtcnst_b
        gtcnst_c gtcnst_d gtcnstmk gtcommmk gtctwr gtctwr_a gtctwr_b gtctwr_c gtctwr_d gtctwrmk gtdept gtdept_a gtdept_b gtdept_c gtdept_d gtdeptbb gtdeptmk gtdpsa gtdpsa_a
        gtdpsamk gtdrop gtdrop_a gtdrop_b gtdropmk gtfire gtfire_a gtfire_b gtfire_c gtfiremk gtfsdf gtfsdf_a gtgate_a gtgate_b gtgateza gtgatezb gtgreen gthpad gthpad_a gthpadbb
        gthpadmk gticbm gticbm_a gticbmmk gtkodk gtkodk_a gtkodk_b gtkodk_c gtlite gtoldcc1 gtoldcc2 gtoldcc3 gtoldcc4 gtoldcc5 gtoldcc6 gtpave gtpile gtpile_a gtpile_b gtpile_c
        gtpilemk gtplug gtplug_a gtplug_b gtplug_c gtplug_d gtplug_e gtplug_f gtplugmk gtpowr gtpowr_a gtpowr_b gtpowrmk gtradr gtradr_a gtradrmk gtsand gtsilo gtsilo_a gtsilo_b
        gtsilomk gtslrgmk gtspot gtspot_a gtspotmk gtt2icon gttech gttech_a gttechmk gtteicon gttick gttickmk gtwall gtweap gtweap_1 gtweap_2 gtweap_a gtweap_b gtweap_c gtweap_d
        gtweapbb gtweapmk gunfire h2o_exp1 h2o_exp2 h2o_exp3 handicon harvestr harvicon healall healone heliicon hlight hmecicon hovricon infdie inviso ionbeam ioncicon jjeticon
        jugger juggicon jumpjet k_light1 k_light2 lasricon lgrysmk1 limped limpicon liteicon loadout logo01 lpsticon lredsmk1 lrotor matt mcvicon medic mediicon mempfx mempicon
        metdebri metlarge metltral metricon metsmall metstral mgun-e mgun-n mgun-ne mgun-nw mgun-s mgun-se mgun-sw mgun-w mhijack missile mltiicon mltimisl mmch mmchicon money
        mouse movelite msslicon mstl mstl_a mstlicon mstlmk mutant mutant2 mutant3 mutcicon mwar mwar_1 mwar_2 mwar_a mwar_b mwar_c mwar_d mwarbb mwaricon mwarmk mwmn naapwr
        naapwr_a naapwrmk nafnce nagate_a nagate_b nagateza nagatezb nahand nahand_a nahand_b nahandmk nahpad nahpad_a nahpadbb nahpadmk nalasr nalasrmk namisl namisl_a namisl_b
        namislmk namntk namntk_a namtnk_a naobel naobel_a naobel_b naobelmk napost napost_a napost_b napost_d napostmk napowr napowr_a napowrmk napuls napuls_a napulsmk napyra
        napyra_a naradr naradr_a naradrmk narefn narefn_a narefn_ar narefn_b narefn_c narefnbb narefnmk nasam nasammk nastlh nastlh_a nastlhmk natech natech_a natechmk natmpl
        natmpl_a natmplmk nawall nawast nawast_a nawast_b nawastbb nawastmk naweap naweap_1 naweap_2 naweap_a naweap_b naweapbb naweapmk nga2icon ngaticon nhpdicon nodtarget2
        npwricon nradicon ntapwr ntapwr_a ntapwrmk ntchicon ntfnce ntgate_a ntgate_b ntgateza ntgatezb nthand nthand_a nthand_b nthandmk nthpad nthpad_a nthpadbb nthpadmk ntlasr
        ntlasrmk ntmisl ntmisl_a ntmisl_b ntmislmk ntmntk ntmntk_a ntmtnk_a ntobel ntobel_a ntobel_b ntobelmk ntpost ntpost_a ntpost_b ntpost_d ntpostmk ntpowr ntpowr_a ntpowrmk
        ntpuls ntpuls_a ntpulsmk ntpyra ntpyra_a ntradr ntradr_a ntradrmk ntrefn ntrefn_a ntrefn_ar ntrefn_b ntrefn_c ntrefnbb ntrefnmk ntsam ntsammk ntstlh ntstlh_a ntstlhmk
        nttech nttech_a nttechmk nttmpl nttmpl_a nttmplmk ntwall ntwast ntwast_a ntwast_b ntwastbb ntwastmk ntweap ntweap_1 ntweap_2 ntweap_a ntweap_b ntweapbb ntweapmk null
        nwalicon nwepicon obl1 obl1_a obl1_b obl1_c obl2 obl2_a obl2_b obl2_c obliicon obmbicon orcaicon otrnicon oxanna palet01 palet02 palet03 palet04 parabomb parach patriot
        paveicon piff piffpiff pilotlit pips pips2 place plticon plugicon pod podring podsicon power poweroff powerp powricon progbar progbar2 progbarm proicon pulsball pulsefx1
        pulsefx2 pulsicon r-dn r-up rad1icon rad2icon rad3icon radar radricon rboticon rclock2 reaper reapicon redlite reficon repair reveal rg01a rg02a rg03a rg03ab rg04a1 rg04a2
        rg05ab1 rg05ab2 rg05b1 rg05b2 rg06ab1 rg06ab2 rg06ab3 rg06ab4 rg06b2 rg06b3 rg06b4 rg07a rg08a rg09abd rg09bd rg09cd rg09d1 rg09d2 rg10ab1 rg11a1 rg12a1 rg12a2 ring ring1
        rn01a rn02a rn03a rn03ab rn04a1 rn04a2 rn05ab1 rn05ab2 rn05b1 rn05b2 rn06ab1 rn06ab2 rn06ab3 rn06ab4 rn06b1 rn06b2 rn06b3 rn06b4 rn07a rn08a rn09abd rn09bd rn09cd rn09d1
        rn09d2 rn10ab1 rn11a1 rn11a2 rn12a1 rn12a2 rrotor s_bang16 s_bang24 s_bang34 s_bang38 s_bang48 s_brnl20 s_brnl30 s_brnl40 s_brnl58 s_clsn16 s_clsn22 s_clsn30 s_clsn42
        s_clsn58 s_tumu22 s_tumu30 s_tumu42 s_tumu60 sam-e sam-n sam-ne sam-nw sam-s sam-se sam-sw sam-w samicon sapcicon sbagicon seekicon select sell sgrysmk1 shadow shapes1
        shapes2 ship shroud shroudx side1 side2 side3 sidegdi1 sidegdi2 sidegdi3 siloicon slav smchicon smech smlogo smokey smokey2 smokland soniicon spoticon sredsmk1 static
        steampuf stnkicon subticon tabs talkbubl target1 target2 techicon tg01a tg02a tg03a tg03ab tg04a1 tg04a2 tg04ab1 tg04ab2 tg05a tg06a1 tg06a2 tg06bc tg07a1 tg07a2 tg07ab1
        tg07ab2 tg08a tg09ab tg10a1 tg10a2 tg11a1 tg11a2 tg12a1 tg12a2 tg12ab1 tg12ab2 tickicon time01 tmplicon tn01a tn02a tn03a tn03ab tn04a1 tn04a2 tn04ab1 tn04ab2 tn05a tn06a1
        tn06a2 tn06bc tn07a1 tn07a2 tn07ab1 tn07ab2 tn08a tn09ab tn10a1 tn10a2 tn11a1 tn11a2 tn12a1 tn12a2 tn12ab1 tn12ab2 torpedo towricon tratos treesprd turbicon turning
        twinkle1 twinkle2 twinkle3 twlt026 twlt036 twlt050 twlt070 twlt070t twlt100 twlt100i twr1icon twr2icon twr3icon umagicon umagon v16 v17 v18 veteran visc_lrg visc_sml
        vislgatk vislrg vissml w_piff wake1 wake2 wallicon wasticon wayp weapicon weaticon web webguy weed weedicon whitlite wood wrench xgrymed1 xgrymed2 xgrysml1 xgrysml2 xplolrg
        xxicon`,
    sno: `
        bigblue blank01 bld01 bld02 bld03 bridge burnt01 burnt02 burnt03 burnt04 burnt05 burnt06 burnt07 burnt08 burnt09 burnt10 burnt11 burnt12 civ01 civ02 civ03 civ04 civ05 civ06
        civ07 civ08 clat01 clat01a clat02 clat02a clat03 clat03a clat04 clat04a clat05 clat05a clat06 clat06a clat07 clat07a clat08 clat08a clat09 clat09a clat10 clat10a clat11
        clat11a clat12 clat12a clat13 clat13a clat14 clat14a clat15 clat15a clat16 clat16a clear01 clear01a clear01b clear01c clear01d clear01e clear01f clear01g clif01 clif02
        cliff01 cliff02 cliff03 cliff04 cliff05 cliff06 cliff07 cliff08 cliff09 cliff10 cliff11 cliff12 cliff13 cliff14 cliff15 cliff16 cliff17 cliff18 cliff19 cliff20 cliff21
        cliff22 cliff23 cliff24 cliff25 cliff26 cliff27 cliff28 cliff29 cliff30 cliff31 cliff32 cliff33 cliff33a cliff34 cliff34a cliff35 cliff36 cliff37 cliff38 cliff39 cliff40
        crate crater01 crater02 crater03 crater04 crater05 crater06 crater07 crater08 crater09 crater10 crater11 crater12 crystal1 crystal2 crystal3 crystal4 dcliff01 dcliff02
        droadc01 droadc02 droadc03 droadc04 droadc05 droadc06 droadc07 droadc08 droadc09 droadc10 droadc11 droadc12 droadc13 droadc14 droadc15 droadc16 droadc17 droadc18 droadc19
        droadc20 droadc21 droadc22 droadc23 droadc24 droadj01 droadj02 droadj03 droadj04 droadj05 droadj06 droadj07 droadj08 droadj09 droadj10 droadj11 droads01 droads02 droads03
        droads04 droads05 droads06 droads07 droads08 droads09 droads10 droads11 droads12 droads13 droads14 droads15 droads16 droads17 droads18 droads19 droads20 droads21 droads22
        droads23 droads24 droads25 droads26 droads27 droads28 droads29 droads30 droads31 droads32 droads33 droads34 droads35 droads36 droads37 droads38 droads39 droads40 droads41
        droads42 droads43 droads44 droads45 droads46 droads47 droads48 droads49 droads50 droads51 droads52 droads53 droads54 droads55 droads56 droads57 droads58 droads59 droads60
        droads61 droads62 droads63 droads64 droads65 droads66 drslpe01 drslpe02 drslpe03 drslpe04 drslpe05 drslpe06 drslpe07 drslpe08 dtunn01 dtunn02 dtunn03 dtunn04 dtunnt01
        dtunnt02 dtunnt03 dtunnt04 flow01 gap gapmake gem01 gem02 gem03 gem04 glat01 glat01a glat02 glat02a glat03 glat03a glat04 glat04a glat05 glat05a glat06 glat06a glat07
        glat07a glat08 glat08a glat09 glat09a glat10 glat10a glat11 glat11a glat12 glat12a glat13 glat13a glat14 glat14a glat15 glat15a glat16 glat16a gold01 gold02 gold03 gold04
        grey01 grey01a grey01b grey01c grey01d grey01e grey01f grey01g hbox hboxmake house01 ice0101 ice0102 ice0103 ice0104 ice0105 ice0106 ice0107 ice0108 ice0109 ice0110 ice0111
        ice0112 ice0113 ice0114 ice0115 ice0116 ice0117 ice0118 ice0119 ice0120 ice0121 ice0122 ice0123 ice0124 ice0125 ice0126 ice0127 ice0128 ice0129 ice0130 ice0131 ice0132
        ice0133 ice0134 ice0135 ice0136 ice0137 ice0138 ice0139 ice0140 ice0141 ice0142 ice0143 ice0144 ice0145 ice0146 ice0147 ice0148 ice0149 ice0150 ice0151 ice0152 ice0153
        ice0154 ice0155 ice0156 ice0157 ice0158 ice0159 ice0160 ice0161 ice0162 ice0163 ice0164 ice0201 ice0202 ice0203 ice0204 ice0205 ice0206 ice0207 ice0208 ice0209 ice0210
        ice0211 ice0212 ice0213 ice0214 ice0215 ice0216 ice0217 ice0218 ice0219 ice0220 ice0221 ice0222 ice0223 ice0224 ice0225 ice0226 ice0227 ice0228 ice0229 ice0230 ice0231
        ice0232 ice0233 ice0234 ice0235 ice0236 ice0237 ice0238 ice0239 ice0240 ice0241 ice0242 ice0243 ice0244 ice0245 ice0246 ice0247 ice0248 ice0249 ice0250 ice0251 ice0252
        ice0253 ice0254 ice0255 ice0256 ice0257 ice0258 ice0259 ice0260 ice0261 ice0262 ice0263 ice0264 ice0301 ice0302 ice0303 ice0304 ice0305 ice0306 ice0307 ice0308 ice0309
        ice0310 ice0311 ice0312 ice0313 ice0314 ice0315 ice0316 ice0317 ice0318 ice0319 ice0320 ice0321 ice0322 ice0323 ice0324 ice0325 ice0326 ice0327 ice0328 ice0329 ice0330
        ice0331 ice0332 ice0333 ice0334 ice0335 ice0336 ice0337 ice0338 ice0339 ice0340 ice0341 ice0342 ice0343 ice0344 ice0345 ice0346 ice0347 ice0348 ice0349 ice0350 ice0351
        ice0352 ice0353 ice0354 ice0355 ice0356 ice0357 ice0358 ice0359 ice0360 ice0361 ice0362 ice0363 ice0364 ishore01 ishore02 ishore03 ishore04 ishore05 ishore06 ishore07
        ishore08 ishore09 ishore10 ishore11 ishore12 ishore13 ishore14 ishore15 ishore16 ishore17 ishore18 ishore19 ishore20 ishore21 ishore22 ishore23 ishore24 ishore25 ishore26
        ishore27 ishore28 ishore29 ishore30 ishore31 ishore32 ishore33 ishore34 ishore35 ishore36 ishore37 ishore38 ishore39 ishore40 ishore41 ishore42 ishore43 ishore44 ishore45
        ishore46 ishore47 ishore48 lobrdg01 lobrdg02 lobrdg03 lobrdg04 lobrdg05 lobrdg06 lobrdg07 lobrdg08 lobrdg09 lobrdg10 lobrdg11 lobrdg12 lobrdg13 lobrdg14 lobrdg15 lobrdg16
        lobrdg17 lobrdg18 lobrdg19 lobrdg20 lobrdg21 lobrdg22 lobrdg23 lobrdg24 lobrdg25 lobrdg26 lobrdg27 lobrdg28 lobrdge1 lobrdge2 lobrdge3 lobrdge4 mine mslo mslomake ovrps01
        ovrps01a ovrps02 ovrps02a ovrps03 ovrps03a ovrps04 ovrps04a ovrps05 ovrps05a ovrps06 ovrps06a ovrps07 ovrps08 ovrps09 ovrps10 ovrps11 ovrps12 ovrps13 ovrps14 ovrps15
        ovrps16 p_end01 p_end02 p_end03 p_end04 pave01 pave02 pave03 pave04 pave05 pave06 pave07 pave08 pave09 pave10 pave11 pave12 pave13 pave14 plat01 plat01a plat02 plat02a
        plat03 plat03a plat04 plat04a plat05 plat05a plat06 plat06a plat07 plat07a plat08 plat08a plat09 plat09a plat10 plat10a plat11 plat11a plat12 plat12a plat13 plat13a plat14
        plat14a plat15 plat15a plat16 plat16a proad01 proad01a proad01b proad01c proad02 proad02a proad02b proad02c proad03 proad04 proad05 proad06 proad07 proad08 proad09 proad10
        proad11 proad12 proad13 proad14 proad15 proad16 proad17 proad18 proad19 proad20 proad21 prslpe01 prslpe02 prslpe03 prslpe04 pvclr01 pvclr01a pvclr01b pvclr01c pvclr01d
        pvclr01e pvclr01f pvclr01g railbrdg ramp01 ramp02 ramp03 ramp04 ramp05 ramp06 ramp07 ramp08 ramp09 ramp10 rlat01 rlat01a rlat02 rlat02a rlat03 rlat03a rlat04 rlat04a rlat05
        rlat05a rlat06 rlat06a rlat07 rlat07a rlat08 rlat08a rlat09 rlat09a rlat10 rlat10a rlat11 rlat11a rlat12 rlat12a rlat13 rlat13a rlat14 rlat14a rlat15 rlat15a rlat16 rlat16a
        rmpfx01 rmpfx01a rmpfx01b rmpfx01c rmpfx02 rmpfx02a rmpfx02b rmpfx02c rmpfx03 rmpfx03a rmpfx03b rmpfx03c rmpfx04 rmpfx04a rmpfx04b rmpfx04c rmpfx05 rmpfx05a rmpfx05b
        rmpfx05c rmpfx06 rmpfx06a rmpfx06b rmpfx06c rmpfx07 rmpfx07a rmpfx07b rmpfx07c rmpfx08 rmpfx08a rmpfx08b rmpfx08c rmpfx09 rmpfx09a rmpfx09b rmpfx09c rmpfx10 rmpfx10a
        rmpfx10b rmpfx10c rmpfx11 rmpfx11a rmpfx11b rmpfx11c rmpfx12 rmpfx12a rmpfx12b rmpfx12c rock01 rock01a rock01b rock01c rock01d rock01e rock01f rock01g rough01 rough02
        rough03 rough04 rough05 rough06 rough07 rough08 rough09 rough10 ruff01 ruff01a ruff01b ruff01c ruff01d ruff01e ruff01f ruff01g ruin01 shore01 shore02 shore03 shore04
        shore05 shore06 shore07 shore08 shore09 shore10 shore11 shore12 shore13 shore14 shore15 shore16 shore17 shore18 shore19 shore20 shore21 shore22 shore23 shore24 shore25
        shore26 shore27 shore28 shore29 shore30 shore31 shore32 shore33 shore34 shore35 shore36 shore37 shore38 shore39 shore40 shore41 shore42 slop01z slop02z slop03z slop04z
        slope01 slope01a slope01b slope01c slope02 slope02a slope02b slope02c slope03 slope03a slope03b slope03c slope04 slope04a slope04b slope04c slope05 slope05a slope05b
        slope05c slope06 slope06a slope06b slope06c slope07 slope07a slope07b slope07c slope08 slope08a slope08b slope08c slope09 slope09a slope09b slope09c slope10 slope10a
        slope10b slope10c slope11 slope11a slope11b slope11c slope12 slope12a slope12b slope12c slope13 slope13a slope13b slope13c slope14 slope14a slope14b slope14c slope15
        slope15a slope15b slope15c slope16 slope16a slope16b slope16c slope17 slope18 slope19 slope20 snow01 snow01a snow01b snow01c snow02 snow03 snow04 srock01 srock02 srock03
        srock04 srock05 tanker01 tib01 tib02 tib03 tib04 tib05 tib06 tib07 tib08 tib09 tib10 tib11 tib12 tib13 tib14 tib15 tib16 tib17 tib18 tib19 tib20 tibtre01 tibtre02 tibtre03
        tovrps01 tovrps01a tovrps02 tovrps02a tovrps03 tovrps03a tovrps04 tovrps04a tovrps05 tovrps05a tovrps06 tovrps06a tovrps07 tovrps08 tovrps09 tovrps10 tovrps11 tovrps12
        tovrps13 tovrps14 tovrps15 tovrps16 tracks01 tracks02 tracks03 tracks04 tracks05 tracks06 tracks07 tracks08 tracks09 tracks10 tracks11 tracks12 tracks13 tracks14 tracks15
        tracks16 tree01 tree02 tree03 tree04 tree05 tree06 tree07 tree08 tree09 tree10 tree11 tree12 tree13 tree14 tree15 tree16 tree17 tree18 tree19 tree20 tree21 tree22 tree23
        tree24 tree25 trock01 trock02 trock03 trock04 trock05 trtunn01 trtunn02 trtunn03 trtunn04 tslope01 tslope02 tslope03 tslope04 tunnel01 tunnel02 tunnel03 tunnel04 tunnet01
        tunnet02 tunnet03 tunnet04 tunnex01 tunnex02 tuntop01 tuntop02 tuntop03 tuntop04 veinatac veinhole veins w-a-01 w-a-02 w-a-03 w-a-04 w-b-01 w-b-02 w-b-03 w-b-04 w-c-01
        w-c-02 w-c-03 w-c-04 w-d-01 w-d-02 w-d-03 w-d-04 wa01x wa02x wa03x wa04x water01 water02 water03 water04 water05 water06 water07 water08 water09 water10 water11 water12
        water13 water14 wb01x wb02x wb03x wb04x wc01x wc02x wc03x wc04x wcliff01 wcliff02 wcliff03 wcliff04 wcliff05 wcliff06 wcliff07 wcliff08 wcliff09 wcliff10 wcliff11 wcliff12
        wcliff13 wcliff14 wcliff15 wcliff16 wcliff17 wcliff18 wcliff19 wcliff20 wcliff21 wcliff22 wcliff23 wcliff24 wcliff25 wcliff26 wcliff27 wcliff28 wd01x wd02x wd03x wd04x
        wslope01 wslope02 wslope03 wslope04`,
    tem: `
        bigblue bigblue3 blank01 blat01 blat01a blat02 blat02a blat03 blat03a blat04 blat04a blat05 blat05a blat06 blat06a blat07 blat07a blat08 blat08a blat09 blat09a blat10
        blat10a blat11 blat11a blat12 blat12a blat13 blat13a blat14 blat14a blat15 blat15a blat16 blat16a bld01 bld02 bld03 blue01 blue01a blue01b blue01c blue01d blue01e blue01f
        blue01g bridge burnt01 burnt02 burnt03 burnt04 burnt05 burnt06 burnt07 burnt08 burnt09 burnt10 burnt11 burnt12 ccliff01 ccliff02 ccliff03 ccliff04 ccliff05 ccliff06 civ01
        civ02 civ03 civ04 civ05 civ06 civ07 civ08 clat01 clat01a clat02 clat02a clat03 clat03a clat04 clat04a clat05 clat05a clat06 clat06a clat07 clat07a clat08 clat08a clat09
        clat09a clat10 clat10a clat11 clat11a clat12 clat12a clat13 clat13a clat14 clat14a clat15 clat15a clat16 clat16a clear01 clear01a clear01b clear01c clear01d clear01e
        clear01f clear01g clif01 clif02 cliff01 cliff02 cliff03 cliff04 cliff05 cliff06 cliff07 cliff08 cliff09 cliff10 cliff11 cliff12 cliff13 cliff14 cliff15 cliff16 cliff17
        cliff18 cliff19 cliff20 cliff21 cliff22 cliff23 cliff24 cliff25 cliff26 cliff27 cliff28 cliff29 cliff30 cliff31 cliff32 cliff32a cliff33 cliff33a cliff34 cliff34a cliff35
        cliff36 cliff37 cliff38 cliff39 cliff40 cliff41 cliff42 crash01 crash02 crash03 crash04 crash05 crash06 crash07 crate crater01 crater02 crater03 crater04 crater05 crater06
        crater07 crater08 crater09 crater10 crater11 crater12 crys01 crys01a crys01b crys01c crys01d crys01e crys01f crys01g crystal1 crystal2 crystal3 crystal4 cylat01 cylat01a
        cylat02 cylat02a cylat03 cylat03a cylat04 cylat04a cylat05 cylat05a cylat06 cylat06a cylat07 cylat07a cylat08 cylat08a cylat09 cylat09a cylat10 cylat10a cylat11 cylat11a
        cylat12 cylat12a cylat13 cylat13a cylat14 cylat14a cylat15 cylat15a cylat16 cylat16a dcliff01 dcliff02 des0101 des0102 des0103 des0104 des0105 des0106 des0107 des0108
        des0109 des0110 des0111 des0112 des0113 des0114 des0115 des0116 des0117 des0118 des0119 des0120 des0121 des0122 des0123 des0124 des0125 des0126 des0127 des0128 des0129
        des0130 des0131 des0132 des0133 des0134 des0135 des0136 des0137 des0138 des0139 des0140 des0141 des0142 des0143 des0144 des0145 des0146 des0147 des0148 des0201 des0202
        des0203 des0204 des0205 des0206 des0207 des0208 des0209 des0210 des0211 des0212 des0213 des0214 des0215 des0216 des0217 des0218 des0219 des0220 des0221 des0222 des0223
        des0224 des0225 des0226 des0227 des0228 des0229 des0230 des0231 des0232 des0233 des0234 des0235 des0236 des0237 des0238 des0239 des0240 des0241 des0242 des0243 des0244
        des0245 des0246 des0247 des0248 dlat01 dlat01a dlat02 dlat02a dlat03 dlat03a dlat04 dlat04a dlat05 dlat05a dlat06 dlat06a dlat07 dlat07a dlat08 dlat08a dlat09 dlat09a
        dlat10 dlat10a dlat11 dlat11a dlat12 dlat12a dlat13 dlat13a dlat14 dlat14a dlat15 dlat15a dlat16 dlat16a droadc01 droadc02 droadc03 droadc04 droadc05 droadc06 droadc07
        droadc08 droadc09 droadc10 droadc11 droadc12 droadc13 droadc14 droadc15 droadc16 droadc17 droadc18 droadc19 droadc20 droadc21 droadc22 droadc23 droadc24 droadj01 droadj02
        droadj03 droadj04 droadj05 droadj06 droadj07 droadj08 droadj09 droadj10 droadj11 droads01 droads02 droads03 droads04 droads05 droads06 droads07 droads08 droads09 droads10
        droads11 droads12 droads13 droads14 droads15 droads16 droads17 droads18 droads19 droads20 droads21 droads22 droads23 droads24 droads25 droads26 droads27 droads28 droads29
        droads30 droads31 droads32 droads33 droads34 droads35 droads36 droads37 droads38 droads39 droads40 droads41 droads42 droads43 droads44 droads45 droads46 droads47 droads48
        droads49 droads50 droads51 droads52 droads53 droads54 droads55 droads56 droads57 droads58 droads59 droads60 droads61 droads62 droads63 droads64 droads65 droads66 drslpe01
        drslpe02 drslpe03 drslpe04 drslpe05 drslpe06 drslpe07 drslpe08 dtunn01 dtunn02 dtunn03 dtunn04 dtunnt01 dtunnt02 dtunnt03 dtunnt04 flow01 fona01 fona02 fona03 fona04 fona05
        fona06 fona07 fona08 fona09 fona10 fona11 fona12 fona13 fona14 fona15 gem01 gem02 gem03 gem04 glat01 glat01a glat02 glat02a glat03 glat03a glat04 glat04a glat05 glat05a
        glat06 glat06a glat07 glat07a glat08 glat08a glat09 glat09a glat10 glat10a glat11 glat11a glat12 glat12a glat13 glat13a glat14 glat14a glat15 glat15a glat16 glat16a gold01
        gold02 gold03 gold04 green01 green01a green01b green01c green01d green01e green01f green01g hbox hboxmake house01 ishore01 ishore02 ishore03 ishore04 ishore05 ishore06
        ishore07 ishore08 ishore09 ishore10 ishore11 ishore12 ishore13 ishore14 ishore15 ishore16 ishore17 ishore18 ishore19 ishore20 ishore21 ishore22 ishore23 ishore24 ishore25
        ishore26 ishore27 ishore28 ishore29 ishore30 ishore31 ishore32 ishore33 ishore34 ishore35 ishore36 ishore37 ishore38 ishore39 ishore40 ishore41 ishore42 ishore43 ishore44
        ishore45 ishore46 ishore47 ishore48 lobrdg01 lobrdg02 lobrdg03 lobrdg04 lobrdg05 lobrdg06 lobrdg07 lobrdg08 lobrdg09 lobrdg10 lobrdg11 lobrdg12 lobrdg13 lobrdg14 lobrdg15
        lobrdg16 lobrdg17 lobrdg18 lobrdg19 lobrdg20 lobrdg21 lobrdg22 lobrdg23 lobrdg24 lobrdg25 lobrdg26 lobrdg27 lobrdg28 lobrdge1 lobrdge2 lobrdge3 lobrdge4 mine mslo mslomake
        ovrps01 ovrps01a ovrps02 ovrps02a ovrps03 ovrps03a ovrps04 ovrps04a ovrps05 ovrps05a ovrps06 ovrps06a ovrps07 ovrps08 ovrps09 ovrps10 ovrps11 ovrps12 ovrps13 ovrps14
        ovrps15 ovrps16 p_end01 p_end02 p_end03 p_end04 pave01 pave02 pave03 pave04 pave05 pave06 pave07 pave08 pave09 pave10 pave11 pave12 pave13 pave14 plat01 plat01a plat02
        plat02a plat03 plat03a plat04 plat04a plat05 plat05a plat06 plat06a plat07 plat07a plat08 plat08a plat09 plat09a plat10 plat10a plat11 plat11a plat12 plat12a plat13 plat13a
        plat14 plat14a plat15 plat15a plat16 plat16a proad01 proad01a proad01b proad01c proad02 proad02a proad02b proad02c proad03 proad04 proad05 proad06 proad07 proad08 proad09
        proad10 proad11 proad12 proad13 proad14 proad15 proad16 proad17 proad18 proad19 proad20 proad21 proadc01 proadc02 proadc03 proadc04 proadc05 proadc06 proadc07 proadc08
        proadc09 proadc10 proadc11 proadc12 proadc13 proadc14 prslpe01 prslpe02 prslpe03 prslpe04 pvclr01 pvclr01a pvclr01b pvclr01c pvclr01d pvclr01e pvclr01f pvclr01g railbrdg
        ramp01 ramp02 ramp03 ramp04 ramp05 ramp06 ramp07 ramp08 ramp09 ramp10 rmpfx01 rmpfx01a rmpfx01b rmpfx01c rmpfx02 rmpfx02a rmpfx02b rmpfx02c rmpfx03 rmpfx03a rmpfx03b
        rmpfx03c rmpfx04 rmpfx04a rmpfx04b rmpfx04c rmpfx05 rmpfx05a rmpfx05b rmpfx05c rmpfx06 rmpfx06a rmpfx06b rmpfx06c rmpfx07 rmpfx07a rmpfx07b rmpfx07c rmpfx08 rmpfx08a
        rmpfx08b rmpfx08c rmpfx09 rmpfx09a rmpfx09b rmpfx09c rmpfx10 rmpfx10a rmpfx10b rmpfx10c rmpfx11 rmpfx11a rmpfx11b rmpfx11c rmpfx12 rmpfx12a rmpfx12b rmpfx12c rough01
        rough02 rough03 rough04 rough05 rough06 rough07 rough08 rough09 rough10 ruff01 ruff01a ruff01b ruff01c ruff01d ruff01e ruff01f ruff01g ruin01 sandy01 sandy01a sandy01b
        sandy01c sandy01d sandy01e sandy01f sandy01g scrin01 scrin02 scrin03 scrin04 scrin05 scrin06 shore01 shore02 shore03 shore04 shore05 shore06 shore07 shore08 shore09 shore10
        shore11 shore12 shore13 shore14 shore15 shore16 shore17 shore18 shore19 shore20 shore21 shore22 shore23 shore24 shore25 shore26 shore27 shore28 shore29 shore30 shore31
        shore32 shore33 shore34 shore35 shore36 shore37 shore38 shore39 shore40 shore41 shore42 slat01 slat01a slat02 slat02a slat03 slat03a slat04 slat04a slat05 slat05a slat06
        slat06a slat07 slat07a slat08 slat08a slat09 slat09a slat10 slat10a slat11 slat11a slat12 slat12a slat13 slat13a slat14 slat14a slat15 slat15a slat16 slat16a slop01z
        slop02z slop03z slop04z slope01 slope01a slope01b slope01c slope02 slope02a slope02b slope02c slope03 slope03a slope03b slope03c slope04 slope04a slope04b slope04c slope05
        slope05a slope05b slope05c slope06 slope06a slope06b slope06c slope07 slope07a slope07b slope07c slope08 slope08a slope08b slope08c slope09 slope09a slope09b slope09c
        slope10 slope10a slope10b slope10c slope11 slope11a slope11b slope11c slope12 slope12a slope12b slope12c slope13 slope13a slope13b slope13c slope14 slope14a slope14b
        slope14c slope15 slope15a slope15b slope15c slope16 slope16a slope16b slope16c slope17 slope18 slope19 slope20 snow01 snow01a snow01b snow01c snow02 snow03 snow04 srock01
        srock02 srock03 srock04 srock05 swamp01 swamp01a swamp01b swamp01c swamp01d swamp01e swamp01f swamp01g swamp02 swamp03 swamp04 swamp05 swamp06 swamp07 swamp08 swamp09
        tanker01 tib01 tib02 tib03 tib04 tib05 tib06 tib07 tib08 tib09 tib10 tib11 tib12 tib13 tib14 tib15 tib16 tib17 tib18 tib19 tib20 tibtre01 tibtre02 tibtre03 tovrps01
        tovrps01a tovrps02 tovrps02a tovrps03 tovrps03a tovrps04 tovrps04a tovrps05 tovrps05a tovrps06 tovrps06a tovrps07 tovrps08 tovrps09 tovrps10 tovrps11 tovrps12 tovrps13
        tovrps14 tovrps15 tovrps16 tracks01 tracks02 tracks03 tracks04 tracks05 tracks06 tracks07 tracks08 tracks09 tracks10 tracks11 tracks12 tracks13 tracks14 tracks15 tracks16
        tree01 tree02 tree03 tree04 tree05 tree06 tree07 tree08 tree09 tree10 tree11 tree12 tree13 tree14 tree15 tree16 tree17 tree18 tree19 tree20 tree21 tree22 tree23 tree24
        tree25 trock01 trock02 trock03 trock04 trock05 trtunn01 trtunn02 trtunn03 trtunn04 tslope01 tslope02 tslope03 tslope04 tunnel01 tunnel02 tunnel03 tunnel04 tunnet01 tunnet02
        tunnet03 tunnet04 tunnex01 tunnex02 tuntop01 tuntop02 tuntop03 tuntop04 ufo veinatac veinhole veins w-a-01 w-a-02 w-a-03 w-a-04 w-b-01 w-b-02 w-b-03 w-b-04 w-c-01 w-c-02
        w-c-03 w-c-04 w-d-01 w-d-02 w-d-03 w-d-04 wa01x wa02x wa03x wa04x water01 water02 water03 water04 water05 water06 water07 water08 water09 water10 water11 water12 water13
        water14 wb01x wb02x wb03x wb04x wc01x wc02x wc03x wc04x wcave01 wcave02 wcave03 wcave04 wcave05 wcave06 wcave07 wcave08 wcliff01 wcliff02 wcliff03 wcliff04 wcliff05
        wcliff06 wcliff07 wcliff08 wcliff09 wcliff10 wcliff11 wcliff12 wcliff13 wcliff14 wcliff15 wcliff16 wcliff17 wcliff18 wcliff19 wcliff20 wcliff21 wcliff22 wcliff23 wcliff24
        wcliff25 wcliff26 wcliff27 wcliff28 wd01x wd02x wd03x wd04x wslope01 wslope02 wslope03 wslope04`,
    txt: `
        tscredit`,
    v00: `
        00-w000 00-w002 00-w004 00-w006 00-w008 00-w010 00-w012 00-w014 00-w016 00-w017 00-w018 00-w020 00-w022 00-w024 00-w026 00-w028 00-w029 00-w030 00-w031 00-w032 00-w034
        00-w036 00-w038 00-w040 00-w042 00-w044`,
    v01: `
        01-w000 01-w002 01-w004 01-w006 01-w008 01-w010 01-w012 01-w014 01-w016 01-w018 01-w020 01-w022 01-w024 01-w026 01-w028 01-w030 01-w031 01-w032 01-w034 01-w036 01-w038
        01-w040 01-w042 01-w044 01-w046`,
    vpl: `
        voxels`,
    vqa: `
        beachead cap_trat cback coup dambreak diskdest empulse eva fs_sb01 fs_title fsgdifnl fsgdiint fsgdim01 fsgdim02 fsgdim03 fsgdim04 fsgdim05 fsgdim06 fsgdim07 fsgdim08
        fsgdim09 fsnodfnl fsnodm01 fsnodm02 fsnodm03 fsnodm04 fsnodm05 fsnodm06 fsnodm07 fsnodm08 fsnodm09 fstback gdi01_sb gdi02_sb gdi03_sb gdi_finl gdi_flag gdi_logo gdi_m02
        gdi_m03 gdi_m04 gdi_m05 gdi_m06 gdi_m07 gdi_m08 gdi_m09a gdi_m09b gdi_m09c gdi_m10a gdi_m11 gdi_m12a gdim09cw gdim09d1 gdimap01 gdimap02 gdimap03 gdimap04 gdimap05 gennodl1
        genwin01 hideseek icbmlnch iceskate intro kill_gdi killmech mechatak mekatk2 n_logo_l n_logo_w nod01_sb nod02_sb nod06abw nod_finl nod_flag nod_m02 nod_m03 nod_m04 nod_m05
        nod_m06 nod_m07 nod_m08 nod_m09 nod_m10 nod_m11 nod_m12 nodmap01 nodmap02 nodmap03 nodmap04 nodmap05 nowcnot orcastrk podasslt retrbtn score sizzle1 startup tenevict
        trainrob ts_title ufoguard unstpble vegawin wwlogo`,
    vxl: `
        1tnk 1tnkbarl 1tnktur 2tnk 2tnkbarl 2tnktur 3tnk 3tnkbarl 3tnktur 4tnk 4tnkbarl 4tnktur apache apc apcw art2 art2barl art2tur arty artybarl axle bggy bike bus car cargocar
        djuggbar dpod dshp ftnk gastank harv heli hind hmec horv hvr hvrtur icbm jeep jeeptur laser lpst m113 m113tur m_emp mcv misl mislchem mislmlti mislorca mislsam mlrs mlrstur
        mmchbarl mnly monocar monoeng mrj mrjtur mtrb mtrs mtrt mwar_nod orca orcab orcatran pick piece probe pulscan repair sapc scrin sgen sonic sonictur stnk subtank tire tran
        trnsport truck2 trucka truckb truk ttnk ttnkbarl ttnktur utnk weed wini`,
};

/** Every name in the list, with its extension. */
export const tiberianSunNames = (): string[] =>
    Object.entries(NAMES).flatMap(([extension, stems]) =>
        stems
            .trim()
            .split(/\s+/)
            .map((stem) => `${stem}.${extension}`)
    );
