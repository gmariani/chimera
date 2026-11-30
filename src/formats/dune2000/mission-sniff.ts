/** Where everything is in a Dune 2000 mission (.MIS), as D2kEditor reads it (_mission.pas, MIT). */
export const MIS = {
    tech: 0,
    money: 8,
    unknown: 40,
    houses: 80,
    ai: 88,
    allegiance: 60952,
    events: 61016,
    conditions: 65624,
    tileSet: 66968,
    tileAttributes: 67168,
    counts: 67368,
    timeLimit: 67370,
    messages: 67374,
    size: 68066,
} as const;
export const EVENT_SIZE = 72;
export const CONDITION_SIZE = 28;
/** The community patch's: up to 256 conditions in all, the 208 past the first 48 always stored. */
const MORE_CONDITIONS = 208;

export interface MissionLayout {
    events: number;
    conditions: number;
    /** The community patch's longer layout. */
    extended: boolean;
    eventAt(i: number): number;
    conditionAt(i: number): number;
}

/**
 * The layout: the game's 68,066 bytes, with at most 64 events and 48 conditions; or the community patch's, which adds a
 * 16-bit count of each, 208 more conditions, and the events past 64, and must come out exactly as long as the file.
 * Null when it's neither.
 */
export function missionLayout(data: Uint8Array): MissionLayout | null {
    if (data.length < MIS.size) return null;
    const extended = data.length > MIS.size;
    let events = data[MIS.counts];
    let conditions = data[MIS.counts + 1];
    if (extended) {
        if (data.length < MIS.size + 4 + MORE_CONDITIONS * CONDITION_SIZE) return null;
        events = data[MIS.size] | (data[MIS.size + 1] << 8);
        conditions = data[MIS.size + 2] | (data[MIS.size + 3] << 8);
        if (conditions > 48 + MORE_CONDITIONS) return null;
        if (data.length !== MIS.size + 4 + MORE_CONDITIONS * CONDITION_SIZE + Math.max(0, events - 64) * EVENT_SIZE) return null;
    } else if (events > 64 || conditions > 48) return null;
    const moreEvents = MIS.size + 4 + MORE_CONDITIONS * CONDITION_SIZE;
    return {
        events,
        conditions,
        extended,
        eventAt: (i) => (i < 64 ? MIS.events + i * EVENT_SIZE : moreEvents + (i - 64) * EVENT_SIZE),
        conditionAt: (i) => (i < 48 ? MIS.conditions + i * CONDITION_SIZE : MIS.size + 4 + (i - 48) * CONDITION_SIZE),
    };
}

/**
 * Laid out as the game's (or the patch's), every house one of the 8 and every allegiance 0, 1 or 2: the length alone
 * isn't enough.
 */
export function sniffMission(data: Uint8Array): boolean {
    if (!missionLayout(data)) return false;
    for (let i = 0; i < 8; i++) if (data[MIS.houses + i] > 7) return false;
    for (let i = 0; i < 64; i++) if (data[MIS.allegiance + i] > 2) return false;
    return true;
}
