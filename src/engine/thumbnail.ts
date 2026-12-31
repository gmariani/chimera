import type { AudioClip, DrawingPreview, FormatDescriptor, Preview } from '../core/types';
import { drawDrawing } from '../lib/draw';

/** A small picture of a file, for the contents list: RGBA, at most `size` pixels on its longer side. */
export interface Thumbnail {
    width: number;
    height: number;
    rgba: Uint8Array;
}

/** A drawing as pixels, twice as big as the thumbnail made from them. */
function drawn(drawing: DrawingPreview, size: number): Thumbnail | null {
    // Tests run where there's nothing to draw on.
    if (typeof OffscreenCanvas === 'undefined' || !drawing.items.length) return null;
    const canvas = new OffscreenCanvas(1, 1);
    drawDrawing(canvas, drawing, (size * 2) / Math.max(drawing.width, drawing.height));
    const { width, height, data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    return { width, height, rgba: new Uint8Array(data.buffer) };
}

/** The first picture a preview shows, as RGBA: a picture, the first frame of pictures that bring their own colors, or a drawing. */
function pictureOf(preview: Preview | undefined, size: number): Thumbnail | null {
    if (!preview) return null;
    if (preview.kind === 'picture') return preview;
    if (preview.kind === 'drawing') return drawn(preview, size);
    if (preview.kind === 'slides' && preview.slides.length) return drawn(preview.draw(0), size);
    if (preview.kind === 'images' && preview.palette && preview.frames[0]) {
        const { width, height, pixels } = preview.frames[0];
        const rgba = new Uint8Array(width * height * 4);
        for (let i = 0; i < pixels.length; i++) {
            const c = pixels[i];
            rgba.set(preview.palette.subarray(c * 3, c * 3 + 3), i * 4);
            rgba[i * 4 + 3] = c === preview.transparentIndex ? 0 : 255;
        }
        return { width, height, rgba };
    }
    if (preview.kind === 'stack') {
        for (const item of preview.items) {
            const found = pictureOf(item.preview, size);
            if (found) return found;
        }
    }
    return null;
}

/**
 * Reads `data` as `format` and shrinks the picture it shows to fit `size` pixels, each thumbnail pixel the average of
 * the pixels it covers (so a line art picture doesn't lose its lines). Null when it shows no picture or can't be read.
 */
export async function thumbnail(data: Uint8Array, format: FormatDescriptor, name: string | null, size: number): Promise<Thumbnail | null> {
    if (!format.thumbnail) return null;
    let preview: Preview | undefined;
    try {
        preview = (await format.load()).parse(data, { name, names: [] }).preview;
    } catch {
        return null;
    }
    const picture = pictureOf(preview, size);
    if (!picture || !picture.width || !picture.height) return null;
    const scale = Math.min(1, size / Math.max(picture.width, picture.height));
    const width = Math.max(1, Math.round(picture.width * scale));
    const height = Math.max(1, Math.round(picture.height * scale));
    const out = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
        const y0 = Math.floor((y * picture.height) / height);
        const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * picture.height) / height));
        for (let x = 0; x < width; x++) {
            const x0 = Math.floor((x * picture.width) / width);
            const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * picture.width) / width));
            // Averaged with the alpha weighing each color, so see-through pixels don't darken the edges.
            let r = 0;
            let g = 0;
            let b = 0;
            let a = 0;
            let n = 0;
            // A huge picture shrunk a long way: every few pixels are enough to average.
            const step = Math.max(1, Math.floor((x1 - x0) / 8));
            for (let sy = y0; sy < y1; sy += step)
                for (let sx = x0; sx < x1; sx += step) {
                    const i = (sy * picture.width + sx) * 4;
                    const alpha = picture.rgba[i + 3];
                    r += picture.rgba[i] * alpha;
                    g += picture.rgba[i + 1] * alpha;
                    b += picture.rgba[i + 2] * alpha;
                    a += alpha;
                    n++;
                }
            const o = (y * width + x) * 4;
            if (a) {
                out[o] = r / a;
                out[o + 1] = g / a;
                out[o + 2] = b / a;
            }
            out[o + 3] = a / n;
        }
    }
    return { width, height, rgba: out };
}

/** The sound a preview plays: its own, a music preview's rendering, a video's track; the first in a stack. */
function soundOf(preview: Preview | undefined): AudioClip | null {
    if (!preview) return null;
    if (preview.kind === 'audio') return preview;
    if ((preview.kind === 'music' || preview.kind === 'video') && preview.audio) return preview.audio;
    if (preview.kind === 'stack') {
        for (const item of preview.items) {
            const found = soundOf(item.preview);
            if (found) return found;
        }
    }
    return null;
}

/** Reads `data` as `format` for the sound it plays, to play from a list of files: null when it has none or can't be read. */
export async function sound(data: Uint8Array, format: FormatDescriptor, name: string | null): Promise<{ wav: Uint8Array; mime?: string } | null> {
    if (!format.sound) return null;
    try {
        const clip = soundOf((await format.load()).parse(data, { name, names: [] }).preview);
        return clip ? { wav: clip.wav, ...(clip.mime ? { mime: clip.mime } : {}) } : null;
    } catch {
        return null;
    }
}
