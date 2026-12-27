/** A sector as a CD holds it, with everything but its data left in. */
export const SECTOR = 2352;
/** The same, with its 96 bytes of subchannels after it. */
export const WITH_SUBCHANNELS = SECTOR + 96;

/** Whether a data sector's 12-byte sync pattern is at `at`: 00, ten FFs, 00. */
export function syncAt(data: Uint8Array, at: number): boolean {
    if (at + 12 > data.length || data[at] !== 0 || data[at + 11] !== 0) return false;
    for (let i = 1; i < 11; i++) if (data[at + i] !== 0xff) return false;
    return true;
}

/** How far apart the sectors are: by which size more of the first ones start with the sync pattern. */
export function sectorSpacing(data: Uint8Array): number {
    let [plain, wide] = [0, 0];
    for (let i = 1; i <= 8; i++) {
        if (syncAt(data, i * SECTOR)) plain++;
        if (syncAt(data, i * WITH_SUBCHANNELS)) wide++;
    }
    return wide > plain || (!plain && data.length === WITH_SUBCHANNELS) ? WITH_SUBCHANNELS : SECTOR;
}

/** A raw CD image that starts with a data track. One of only sound has nothing to tell it by. */
export const sniffCdRaw = (data: Uint8Array): boolean => data.length >= SECTOR && syncAt(data, 0) && data[15] <= 2;
