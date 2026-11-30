/**
 * Where everything is in Dune 2000's Templates.bin (its rules: units, buildings, weapons, explosions, the art tables
 * and names), as D2kEditor lays it out (_structures.pas, TTemplatesBinFile, MIT) and OpenD2K pins its sizes
 * (src/formats/templates.hpp, GPL 3; facts only). 133,140 bytes in the original game.
 */

export const TEMPLATES_SIZE = 133140;
export const UNIT_SLOTS = 60;
export const BUILDING_SLOTS = 100;
export const WEAPON_SLOTS = 64;
export const EXPLOSION_SLOTS = 64;
export const UNIT_ART_SLOTS = 90;
export const BUILDING_ART_SLOTS = 120;
export const UNIT_SIZE = 256;
export const BUILDING_SIZE = 268;
export const WEAPON_SIZE = 28;
export const EXPLOSION_SIZE = 8;

/** Each part's place: its offset, and how many bytes a slot (or the whole, for single values). */
export const AT = {
    units: 0,
    buildings: UNIT_SLOTS * UNIT_SIZE,
    weapons: UNIT_SLOTS * UNIT_SIZE + BUILDING_SLOTS * BUILDING_SIZE,
    explosions: UNIT_SLOTS * UNIT_SIZE + BUILDING_SLOTS * BUILDING_SIZE + WEAPON_SLOTS * WEAPON_SIZE,
    unitArtAnimationFrames: 44464,
    unitArtDirectionFrames: 44824,
    unitArtCount: 45184,
    unitCount: 45188,
    animationArtCount: 45189,
    animationArtFrames: 45193,
    explosionCount: 45449,
    weaponCount: 45450,
    projectileArtDirections: 45454,
    projectileArtCount: 45710,
    buildingArtCount: 45711,
    buildingArtDirections: 45715,
    buildingCount: 46195,
    buildingNames: 46196,
    weaponNames: 91196,
    explosionNames: 94396,
    unitNames: 97596,
    unitGroupNames: 124596,
    buildingGroupNames: 127596,
    groupIds: 132596,
    animationArtFlags: 132682,
    buildingAnimationFrames: 132938,
    buildupArtFrames: 133038,
    buildingGroupCount: 133138,
    unitGroupCount: 133139,
} as const;

/** A NUL-padded name of `width` bytes at `at`. */
export function fixedName(data: Uint8Array, at: number, width: number): string {
    let s = '';
    for (let i = 0; i < width && at + i < data.length && data[at + i]; i++) s += String.fromCharCode(data[at + i]);
    return s;
}

export interface TemplateNames {
    units: string[];
    buildings: string[];
    weapons: string[];
    explosions: string[];
    unitGroups: string[];
    buildingGroups: string[];
    counts: { units: number; buildings: number; weapons: number; explosions: number; unitGroups: number; buildingGroups: number };
}

/** The names and counts, read as far as the counts say; null when the bytes aren't a Templates.bin. */
export function templateNames(data: Uint8Array): TemplateNames | null {
    if (data.length < TEMPLATES_SIZE) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const counts = {
        units: data[AT.unitCount],
        buildings: data[AT.buildingCount],
        weapons: view.getInt32(AT.weaponCount, true),
        explosions: data[AT.explosionCount],
        unitGroups: data[AT.unitGroupCount],
        buildingGroups: data[AT.buildingGroupCount],
    };
    if (counts.units > UNIT_SLOTS || counts.buildings > BUILDING_SLOTS || counts.weapons < 0 || counts.weapons > WEAPON_SLOTS || counts.explosions > EXPLOSION_SLOTS) return null;
    if (counts.unitGroups > UNIT_SLOTS || counts.buildingGroups > BUILDING_SLOTS) return null;
    const names = (at: number, n: number, width: number) => Array.from({ length: n }, (_, i) => fixedName(data, at + i * width, width));
    return {
        units: names(AT.unitNames, counts.units, 450),
        buildings: names(AT.buildingNames, counts.buildings, 450),
        weapons: names(AT.weaponNames, counts.weapons, 50),
        explosions: names(AT.explosionNames, counts.explosions, 50),
        unitGroups: names(AT.unitGroupNames, counts.unitGroups, 50),
        buildingGroups: names(AT.buildingGroupNames, counts.buildingGroups, 50),
        counts,
    };
}

/** Printable ASCII, as every name in the game's file is. */
const printable = (s: string) => /^[\x20-\x7e]*$/.test(s);

/**
 * Exactly as long as the original game's, counts within their tables, and every name counted printable and set: the
 * names are most of the file, and nothing else has them where these do.
 */
export function sniffTemplates(data: Uint8Array): boolean {
    if (data.length !== TEMPLATES_SIZE) return false;
    const t = templateNames(data);
    if (!t || !t.counts.units || !t.counts.buildings) return false;
    const all = [...t.units, ...t.buildings, ...t.unitGroups, ...t.buildingGroups];
    return all.every(printable) && t.units.every(Boolean) && t.unitGroups.every(Boolean);
}

/** A name in the game's capitals, as people write it: “LIGHT_INF” as “Light Inf”, keeping “MCV” and “AT”. */
export function titleCase(name: string): string {
    return name
        .split(/[_ ]+/)
        .filter(Boolean)
        .map((w) => (/^(MCV|AT|SP|CHOAM|HMG|LMG|FR|MTANK|\d+MM)$/.test(w) ? w : w[0] + w.slice(1).toLowerCase()))
        .join(' ');
}
