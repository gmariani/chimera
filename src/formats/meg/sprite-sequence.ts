import type { Entry, Preview } from '../../core/types';
import { pixelBuffer } from '../../core/limits';
import tga from '../tga';
import { readSpriteMeta, type SpriteMeta } from './sniff';
import { pictureOf, placeFrame, placementProblems } from './sprite-meta';
import { maxOf } from '../../core/math';

/**
 * A sprite's frames, as the C&C Remastered Collection keeps them: a ZIP of TGAs named in order (veh-hit3-0000.tga,
 * -0001, …), each cropped to what's drawn, with a .meta beside it saying where the crop goes in the whole frame. Put
 * back in place and played in order, they're the animation. Frames are decoded only when they're shown.
 *
 * In the game, every animation's frames share one size (416 of its 425 ZIPs are animations; the rest hold one frame).
 * Should a sequence's sizes differ, each is centered in the largest, as nothing says otherwise. The game sets its own speed for each animation (in its INI and XML files, not here), so they
 * play at 15 frames a second.
 */

const FPS = 15;
/** Frames in a sequence, at most: past it, it's a folder of pictures, not an animation. */
const MOST_FRAMES = 4096;
const natural = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' });
const base = (name: string) =>
    name
        .replace(/^.*[\\/]/, '')
        .replace(/\.[^.]+$/, '')
        .toLowerCase();

export interface Sequence {
    preview: Preview;
    summary: [string, string];
    warnings: string[];
}

/** The animation a ZIP's TGA frames make, or null when its files aren't one. */
export function spriteSequence(entries: Entry[]): Sequence | null {
    const pictures = entries.filter((e) => /\.tga$/i.test(e.name ?? '')).sort((a, b) => natural.compare(a.name!, b.name!));
    const metas = new Map(entries.filter((e) => /\.meta$/i.test(e.name ?? '')).map((e) => [base(e.name!), e]));
    if (pictures.length < 2 || pictures.length > MOST_FRAMES) return null;
    const frames: { picture: Entry; meta: SpriteMeta; width: number; height: number }[] = [];
    const problems: string[] = [];
    for (const picture of pictures) {
        const d = picture.data;
        if (d.length < 18) return null;
        const [width, height] = [d[12] | (d[13] << 8), d[14] | (d[15] << 8)];
        const metaEntry = metas.get(base(picture.name!));
        const meta = metaEntry ? readSpriteMeta(metaEntry.data) : null;
        if (metaEntry && !meta) problems.push(`${metaEntry.name} isn’t a frame’s placement`);
        if (meta) for (const p of placementProblems(meta, { width, height })) problems.push(`${metaEntry!.name}: ${p}`);
        frames.push({ picture, meta: meta ?? { size: [width, height], crop: [0, 0, width, height] }, width, height });
    }
    // Without any placements, it's only an animation if every frame is the same size.
    if (!metas.size && frames.some((f) => f.width !== frames[0].width || f.height !== frames[0].height)) return null;
    // maxOf, not Math.max(...), for a list the file decides the length of (AGENTS.md).
    const width = maxOf(frames.map((f) => f.meta.size[0]));
    const height = maxOf(frames.map((f) => f.meta.size[1]));
    if (!width || !height) return null;
    pixelBuffer(width, height, 4, 'A frame');
    const sizes = new Set(frames.map((f) => f.meta.size.join(' × ')));
    let cached: { index: number; rgba: Uint8Array } | null = null;
    return {
        summary: [
            'Animation',
            `${frames.length.toLocaleString('en-US')} frames of ${width} × ${height}${sizes.size > 1 ? ` (frames of ${sizes.size} sizes, each centered)` : ''}, played at ${FPS} a second`,
        ],
        warnings: problems.length
            ? [
                  `${problems.length.toLocaleString('en-US')} ${problems.length === 1 ? 'frame’s placement doesn’t' : 'frames’ placements don’t'} fit: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '; …' : ''}.`,
              ]
            : [],
        preview: {
            kind: 'video',
            width,
            height,
            frameCount: frames.length,
            fps: FPS,
            transparent: true,
            frame(index) {
                if (cached?.index !== index) {
                    const f = frames[Math.max(0, Math.min(frames.length - 1, index))];
                    let rgba: Uint8Array;
                    try {
                        const picture = pictureOf(tga.parse(f.picture.data, { name: f.picture.name, names: [] }).preview);
                        const at: [number, number] = [Math.floor((width - f.meta.size[0]) / 2), Math.floor((height - f.meta.size[1]) / 2)];
                        rgba = picture ? placeFrame(f.meta, picture, [width, height], at) : new Uint8Array(width * height * 4);
                    } catch {
                        // A frame that doesn't read is left empty; opening it from Contents says why.
                        rgba = new Uint8Array(width * height * 4);
                    }
                    cached = { index, rgba };
                }
                // A copy each time: what goes to the page is handed over, and gone from here after.
                return { rgba: cached.rgba.slice() };
            },
        },
    };
}
