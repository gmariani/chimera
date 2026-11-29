import { field } from '../../core/bytes';
import { pixelBuffer } from '../../core/limits';
import type { Field, FormatParser, Link, Preview } from '../../core/types';
import tga from '../tga';
import { readSpriteMeta, type SpriteMeta } from './sniff';

/**
 * Sprite frame placement (.meta): the C&C Remastered Collection keeps each frame of its sprites as a TGA cropped to
 * what's drawn, in a ZIP inside its TEXTURES MEGs, and beside each a .meta file saying where the crop goes in the whole
 * frame: {"size":[width,height],"crop":[left,top,right,bottom]}. The box is in pixels from the frame's top left, its
 * right and bottom just past the picture (so right − left is the TGA's width).
 *
 * Undocumented; worked out from the game's files: in all 29,157 of them (in TEXTURES_COMMON, _RA and _TD), the box
 * is exactly its TGA's size, and inside the frame.
 */

/** Problems with a frame's placement, in words: its box outside the frame, or not its picture's size. */
export function placementProblems(meta: SpriteMeta, picture?: { width: number; height: number }): string[] {
    const [w, h] = meta.size;
    const [x0, y0, x1, y1] = meta.crop;
    const out: string[] = [];
    if (x1 <= x0 || y1 <= y0) out.push(`its crop box (${x0}, ${y0} to ${x1}, ${y1}) is empty or inside out`);
    else if (x1 > w || y1 > h) out.push(`its crop box (${x0}, ${y0} to ${x1}, ${y1}) runs outside the ${w} × ${h} frame`);
    if (picture && (x1 - x0 !== picture.width || y1 - y0 !== picture.height)) out.push(`its crop box is ${x1 - x0} × ${y1 - y0}, but the picture beside it is ${picture.width} × ${picture.height}`);
    return out;
}

/** The picture drawn in its place on the whole frame, see-through around it. */
export function placeFrame(meta: SpriteMeta, picture: { width: number; height: number; rgba: Uint8Array }, canvas = meta.size, at: [number, number] = [0, 0]): Uint8Array {
    const [w, h] = canvas;
    const out = pixelBuffer(w, h, 4, 'The frame');
    const [x0, y0] = meta.crop;
    for (let y = 0; y < picture.height; y++) {
        const ty = y + y0 + at[1];
        if (ty < 0 || ty >= h) continue;
        for (let x = 0; x < picture.width; x++) {
            const tx = x + x0 + at[0];
            if (tx < 0 || tx >= w) continue;
            out.set(picture.rgba.subarray((y * picture.width + x) * 4, (y * picture.width + x) * 4 + 4), (ty * w + tx) * 4);
        }
    }
    return out;
}

/** A picture preview's own: the first picture, or the first in a stack. */
export function pictureOf(preview: Preview | undefined): { width: number; height: number; rgba: Uint8Array } | null {
    if (preview?.kind === 'picture') return preview;
    if (preview?.kind === 'stack') return pictureOf(preview.items[0]?.preview);
    return null;
}

const parser: FormatParser = {
    parse(data, context) {
        const meta = readSpriteMeta(data);
        if (!meta) throw new Error('This isn’t a sprite frame’s placement: it isn’t {"size":[w,h],"crop":[x0,y0,x1,y1]}.');
        const text = String.fromCharCode(...data);
        // Each number's place in the text, for the structure.
        const numbers: Field[] = [];
        const names = ['Frame width', 'Frame height', 'Left', 'Top', 'Right', 'Bottom'];
        const notes = [
            'The whole frame, as the game draws it.',
            undefined,
            'Where the cropped picture starts, from the frame’s left.',
            'From the frame’s top.',
            'Just past the picture’s right edge.',
            'Just past its bottom edge.',
        ];
        let i = 0;
        for (const m of text.matchAll(/\d+/g)) {
            numbers.push(field(names[i], m.index, m[0].length, m[0], notes[i]));
            i++;
        }
        const [w, h] = meta.size;
        const [x0, y0, x1, y1] = meta.crop;
        const fields: Field[] = [
            {
                name: 'Placement',
                offset: 0,
                length: data.length,
                value: `${x1 - x0} × ${y1 - y0} at ${x0}, ${y0} in ${w} × ${h}`,
                children: [
                    { name: 'size', offset: text.indexOf('"size"'), length: text.indexOf(']') + 1 - text.indexOf('"size"'), children: numbers.slice(0, 2) },
                    { name: 'crop', offset: text.indexOf('"crop"'), length: text.lastIndexOf(']') + 1 - text.indexOf('"crop"'), children: numbers.slice(2) },
                ],
            },
        ];

        // The picture it's for: the TGA of the same name, among the files in use.
        const pictureName = (context.name ?? context.label ?? '').replace(/^.*[\\/]/, '').replace(/\.meta$/i, '.tga');
        const links: Link[] = [];
        let picture: { width: number; height: number; rgba: Uint8Array } | null = null;
        if (pictureName.endsWith('.tga') && context.find) {
            const found = context.find(pictureName)[0];
            links.push({ name: pictureName, role: 'Frame picture', source: found?.source });
            if (found)
                try {
                    picture = pictureOf(tga.parse(found.data, { name: pictureName, names: [] }).preview);
                } catch {
                    picture = null;
                }
        }
        const warnings = placementProblems(meta, picture ?? undefined).map((p) => `${p[0].toUpperCase()}${p.slice(1)}.`);
        return {
            title: 'Sprite frame placement (C&C Remastered)',
            summary: [
                ['Frame', `${w} × ${h}`],
                ['Picture', `${x1 - x0} × ${y1 - y0}, at ${x0}, ${y0}`],
            ],
            fields,
            preview: picture ? { kind: 'picture', width: w, height: h, rgba: placeFrame(meta, picture) } : undefined,
            wanted: picture || !pictureName.endsWith('.tga') ? undefined : `Open ${pictureName} as well (the TGA beside it in its ZIP) to see the frame in its place.`,
            links,
            warnings,
        };
    },
};

export default parser;
