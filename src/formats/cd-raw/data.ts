import { wav } from '../westwood/adpcm';
import { SECTOR, syncAt } from './sniff';

/** Bytes of data in most data sectors. */
export const DATA = 2048;
/** All that follows the header of a mode 2 sector. */
export const FORMLESS_DATA = 2336;

const same = (data: Uint8Array, a: number, b: number) => data[a] === data[b] && data[a + 1] === data[b + 1] && data[a + 2] === data[b + 2] && data[a + 3] === data[b + 3];
/** Whether the subheader at `at` is there twice, as CD-ROM XA has it. */
export const twice = (data: Uint8Array, at: number) => same(data, at, at + 4);
const blank = (data: Uint8Array, at: number) => !(data[at] | data[at + 1] | data[at + 2] | data[at + 3]);

/** Whether mode 2 sectors are CD-ROM XA's: any has its subheader twice, and not as zeros. `at` is where the first one's would be. */
export function isXa(data: Uint8Array, at: number, count: number, spacing: number, counts?: (sector: number) => boolean): boolean {
    for (let i = 0; i < count; i++) if ((!counts || counts(i)) && twice(data, at + i * spacing) && !blank(data, at + i * spacing)) return true;
    return false;
}

/**
 * The data in a track's sectors, as its cue sheet says they're kept: `size` bytes each, whole (2,352), without the sync
 * and header (2,336), or only the data.
 */
export function dataOf(track: Uint8Array, size: number): Uint8Array {
    if (size !== SECTOR && size !== FORMLESS_DATA) return track;
    const count = Math.floor(track.length / size);
    const header = size === SECTOR ? 16 : 0;
    const mode2 = !header || track[15] === 2;
    const xa = mode2 && isXa(track, header, count, size);
    const kept = mode2 && !xa ? FORMLESS_DATA : DATA;
    const out = new Uint8Array(count * kept);
    for (let i = 0; i < count; i++) {
        const at = i * size;
        if (header && syncAt(track, at) && track[at + 15] === 0) continue;
        const start = at + header + (xa ? 8 : 0);
        out.set(track.subarray(start, start + kept), i * kept);
    }
    return out;
}

/** Audio sectors as a WAV; `swapped` when each sample's high byte comes first. */
export function soundOf(sectors: Uint8Array, swapped = false): Uint8Array {
    const samples = sectors.slice(0, sectors.length & ~3);
    if (swapped) for (let i = 0; i < samples.length; i += 2) [samples[i], samples[i + 1]] = [samples[i + 1], samples[i]];
    return wav(new Int16Array(samples.buffer), 44_100, 2);
}

export const isSilent = (data: Uint8Array) => data.every((b) => !b);
