import type { Companion } from '../../core/types';
import { type IniSection, iniSections } from '../ini-sections';
import type { Links } from '../links';
import { expandPalette } from './vga';

/**
 * Which palette TS and RA2 draw a sprite with. A sprite doesn't say, and neither game keeps a list, but what the sprite
 * is settles it: sidebar icons take cameo.pal, the cursor mousepal.pal, explosions and the like anim.pal, trees and
 * tiles the theater's isotem.pal, and units and buildings its unittem.pal.
 *
 * What it is comes from the games' own rules.ini and art.ini when they're among the files in use, with ModEnc's pages
 * on the settings that change it (https://modenc.renegadeprojects.com: AltPalette, ShouldUseCellDrawer,
 * TerrainPalette), and for a theater's sprites from what the maps follow (map-iso.ts). Without them only a name that
 * can't mean anything else counts. Suggesting a palette at all is TibSun Editor's idea
 * (https://github.com/stxrdust999/tibsun_editor); it goes by how names start, which finds 35 of TS's 150 animations.
 */

type Kind = 'unit' | 'anim' | 'terrain' | 'icon';
interface Use {
    kind: Kind;
    /** The names of its files have the theater as their second letter (gtcnst.shp, gacnst.shp). */
    byTheater?: boolean;
    /** Art with a palette of its own (Palette=lib is libtem.pal). */
    own?: string;
}

/** The theaters' extensions, which also end the names of their palettes, and the letter each puts second in a building's name. */
const THEATER_OF: Record<string, string> = { t: 'tem', a: 'sno', u: 'urb', d: 'des', l: 'lun', n: 'ubn' };
const THEATERS = new Set(Object.values(THEATER_OF));

const WHY: Record<Kind, string> = {
    unit: 'units and buildings',
    anim: 'animations',
    terrain: 'the land and what stands on it',
    icon: 'sidebar icons',
};

const yes = (v: string | undefined) => /^(yes|true|1)$/i.test(v ?? '');
const no = (v: string | undefined) => /^(no|false|0)$/i.test(v ?? '');

/** Every section of these INIs, as settings by name, the first one to say something winning. */
function settings(files: Uint8Array[]): Map<string, Map<string, string>> {
    const out = new Map<string, Map<string, string>>();
    const read = (s: IniSection) => {
        const name = s.name.toLowerCase();
        let into = out.get(name);
        if (!into) out.set(name, (into = new Map()));
        // A list's names are numbers, which start again in an expansion's INI: its entries go by their value.
        const list = /(types|animations)$/.test(name);
        for (const e of s.entries) {
            const key = list ? e.value.toLowerCase() : e.key.toLowerCase();
            if (!into.has(key)) into.set(key, e.value);
        }
    };
    for (const f of files) iniSections(new TextDecoder('latin1').decode(f)).forEach(read);
    return out;
}

/** What each sprite is, by its name without the extension, from the rules and art INIs. */
function usesOf(rulesFiles: Uint8Array[], artFiles: Uint8Array[]): Map<string, Use> {
    const [rules, art] = [settings(rulesFiles), settings(artFiles)];
    const uses = new Map<string, Use>();
    const imageOf = (id: string) => (art.get(id)?.get('image') ?? id).toLowerCase();
    const listed = (name: string) => [...(rules.get(name)?.keys() ?? [])];

    for (const id of listed('animations')) {
        const look = art.get(id);
        // One with a version for each theater is on a building, even one no building names.
        const byTheater = yes(look?.get('newtheater'));
        uses.set(imageOf(id), { kind: yes(look?.get('altpalette')) || (byTheater && !no(look?.get('shouldusecelldrawer'))) ? 'unit' : 'anim', byTheater });
    }
    for (const list of ['buildingtypes', 'infantrytypes', 'vehicletypes', 'aircrafttypes'])
        for (const id of listed(list)) {
            const name = (rules.get(id)?.get('image') ?? id).toLowerCase();
            const look = art.get(name);
            uses.set(imageOf(name), { kind: yes(look?.get('terrainpalette')) ? 'terrain' : 'unit', byTheater: yes(look?.get('newtheater')), own: look?.get('palette')?.toLowerCase() });
        }
    // What a building is drawn with goes for the animations on it too, unless one says otherwise.
    for (const look of art.values())
        for (const [key, value] of look) {
            if (/^(alt)?cameo$/.test(key)) uses.set(value.toLowerCase(), { kind: 'icon' });
            else if (/^(buildup|bibshape|deployinganim|dooranim|underdooranim)$|^(active|idle|special|super|production|powerup\d)anim/.test(key) && !/^(yes|no|true|false|-?\d+)?$/i.test(value)) {
                const id = value.toLowerCase();
                const kind = no(art.get(id)?.get('shouldusecelldrawer')) ? 'anim' : yes(look.get('terrainpalette')) ? 'terrain' : 'unit';
                uses.set(imageOf(id), { kind, byTheater: yes(look.get('newtheater')) || yes(art.get(id)?.get('newtheater')), own: look.get('palette')?.toLowerCase() });
            }
        }
    return uses;
}

let last: { files: Uint8Array[]; uses: Map<string, Use> } | null = null;
/** The same INIs serve every sprite opened after, so the last ones read are kept. */
function cachedUses(rules: Uint8Array[], art: Uint8Array[]): Map<string, Use> {
    const files = [...rules, ...art];
    if (last?.files.length !== files.length || !files.every((f, i) => f === last!.files[i])) last = { files, uses: usesOf(rules, art) };
    return last!.uses;
}

type Find = ((name: string) => Companion[]) | undefined;
const RULES = ['rules.ini', 'firestrm.ini', 'rulesmd.ini'];
const ART = ['art.ini', 'artfs.ini', 'artmd.ini'];

/** The palettes' names to look for, best first, and what they're for; null when nothing says. */
function wantedFor(name: string, find: Find, links: Links): { names: string[]; why: string } | null {
    const [, base, ext] = name.toLowerCase().match(/^(.+)\.([a-z]+)$/) ?? [];
    if (!base) return null;
    if (THEATERS.has(ext)) {
        // Ore and Tiberium are recolored from the rules, each game in its own way.
        if (/^(tib\d|btib|gem|gold|vein)/.test(base)) return null;
        const kind = /^(tibtre|bigblu)/.test(base) ? 'unit' : 'terrain';
        return { names: [`${kind === 'unit' ? 'unit' : 'iso'}${ext}.pal`], why: WHY[kind] };
    }
    if (ext !== 'shp') return null;
    if (base === 'mouse') return { names: ['mousepal.pal'], why: 'the mouse cursor' };

    const files = (names: string[]) => names.flatMap((n) => (find?.(n).slice(0, 1) ?? []).map((file) => ({ n, file })));
    const [rules, art] = [files(RULES), files(ART)];
    const data = (list: typeof art) => list.map(({ file }) => file.data);
    const uses = art.length ? cachedUses(data(rules), data(art)) : null;
    // A building's name has the theater second; its art goes by the name with an A, or as it is.
    const use = uses?.get(base) ?? [`${base[0]}a${base.slice(2)}`, `${base[0]}t${base.slice(2)}`].map((n) => uses?.get(n)).find((u) => u?.byTheater);
    if (!use) return base.endsWith('icon') ? { names: ['cameo.pal'], why: WHY.icon } : null;
    for (const { n, file } of [...rules, ...art]) links.use(n, file, 'What the sprite is, and so its palette');
    const theater = (use.byTheater && THEATER_OF[base[1]]) || 'tem';
    if (use.own) return { names: [`${use.own}${theater}.pal`, `${use.own}tem.pal`], why: 'this one alone' };
    if (use.kind === 'icon') return { names: ['cameo.pal'], why: WHY.icon };
    if (use.kind === 'anim') return { names: ['anim.pal'], why: WHY.anim };
    return { names: [`${use.kind === 'unit' ? 'unit' : 'iso'}${theater}.pal`], why: WHY[use.kind] };
}

export interface SpritePalette {
    /** For the preview: the colors, and the file they came from. Empty when the file isn't among those in use. */
    preview: { palette?: Uint8Array; paletteName?: string };
    /** What to say about it. */
    summary: [string, string][];
}

/** The palette the game draws this sprite or tile with, when that can be told, noted in `links`. */
export function spritePalette(name: string | null, find: Find, links: Links): SpritePalette {
    const wanted = name ? wantedFor(name, find, links) : null;
    if (!wanted) return { preview: {}, summary: [] };
    const role = `Palette (for ${wanted.why})`;
    for (const n of wanted.names) {
        const found = find?.(n).find((c) => c.data.length >= 768);
        if (!found) continue;
        links.use(n, found, role);
        return { preview: { palette: expandPalette(found.data.subarray(0, 768)), paletteName: n }, summary: [['Palette', `${n}, for ${wanted.why}`]] };
    }
    if (find) links.miss(wanted.names[0], role);
    return { preview: {}, summary: [['Palette', `${wanted.names[0]}, for ${wanted.why} (not among the files in use)`]] };
}
