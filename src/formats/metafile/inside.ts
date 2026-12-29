import { MAX_PIXELS } from '../../core/limits';
import type { DrawingPreview } from '../../core/types';
import emf from './emf';
import { PLACEABLE, sniffEmf, sniffWmf } from './sniff';
import wmf from './wmf';

/** Metafiles inside other files: documents, help files, messages. They're drawn there as they are on their own. */

/** What a metafile kept in a file costs, in pixels: its bitmaps', and about what each thing it draws takes. */
const costOf = (d: DrawingPreview): number => d.pictures.reduce((a, p) => a + p.width * p.height, 0) + d.items.reduce((a, i) => a + 125 + (i.kind === 'drawing' ? costOf(i.drawing) : 0), 0);

/** Draws a file's metafiles, up to a limit for all its pictures together: a small file can have thousands, each unpacking to a large one. */
export class MetafileDrawer {
    private left = MAX_PIXELS;

    get open(): boolean {
        return this.left > 0;
    }
    /** Takes room for as many pixels; false when there isn't enough. A document's other pictures share it. */
    spend(pixels: number): boolean {
        this.left -= pixels;
        return this.left >= 0;
    }

    /** A WMF or EMF drawn, or null when it's neither, can't be read, draws nothing, or there's no room left. */
    draw(data: Uint8Array): DrawingPreview | null {
        const reader = sniffWmf(data) ? wmf : sniffEmf(data) ? emf : null;
        if (!reader || !this.open) return null;
        try {
            const { preview } = reader.parse(data, { name: null, names: [] });
            const shown = preview?.kind === 'stack' ? preview.items[0].preview : preview;
            if (shown?.kind !== 'drawing') return null;
            return this.spend(costOf(shown)) ? shown : null;
        } catch {
            return null;
        }
    }
}

/**
 * A WMF kept without the size it's to be shown at, given the header a .wmf file says it in (Aldus's placeable one): the
 * box, in units with `inch` of them to an inch. One that has the header stays as it is.
 */
export function placeable(data: Uint8Array, width: number, height: number, inch = 2540): Uint8Array {
    if (data.length >= 4 && (data[0] | (data[1] << 8) | (data[2] << 16) | (data[3] << 24)) >>> 0 === PLACEABLE) return data;
    const out = new Uint8Array(22 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, PLACEABLE, true);
    v.setUint16(10, width, true);
    v.setUint16(12, height, true);
    v.setUint16(14, inch, true);
    let sum = 0;
    for (let i = 0; i < 20; i += 2) sum ^= v.getUint16(i, true);
    v.setUint16(20, sum, true);
    out.set(data, 22);
    return out;
}
