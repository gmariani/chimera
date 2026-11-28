import { useEffect, useRef, useState } from 'react';
import { engine } from '../engine';
import type { Thumbnail } from '../engine/thumbnail';
import type { TypedEntry } from '../lib/inspect';

/** Pixels on a thumbnail's longer side. */
export const THUMBNAIL_SIZE = 40;
/** Files bigger than this aren't read for a thumbnail: reading them takes too long for a list. */
const MOST_BYTES = 32 << 20;

/** Thumbnails made already, by the bytes they're of; each asked for once. */
const made = new WeakMap<Uint8Array, Promise<Thumbnail | null>>();

/** One requested at a time, in the order the rows came into view, so a long list doesn't queue hundreds at once. */
let queue: Promise<unknown> = Promise.resolve();

function thumbnailOf(t: TypedEntry): Promise<Thumbnail | null> {
    let found = made.get(t.entry.data);
    if (!found) {
        found = queue.then(() => engine.thumbnail(t.entry.data, t.fileName, t.format.id, THUMBNAIL_SIZE).catch(() => null));
        queue = found;
        made.set(t.entry.data, found);
    }
    return found;
}

/** Whether a file is one a thumbnail is made for. */
export const hasThumbnail = (t: TypedEntry) => !!t.format.thumbnail && t.entry.size <= MOST_BYTES;

/** A file's thumbnail, made once its row comes into view; empty while it's made, or when there's none. */
export function EntryThumbnail({ entry }: { entry: TypedEntry }) {
    const box = useRef<HTMLSpanElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const [picture, setPicture] = useState<Thumbnail | null>(null);

    useEffect(() => {
        const element = box.current;
        if (!element || !hasThumbnail(entry)) return;
        let live = true;
        const seen = new IntersectionObserver(
            (changes) => {
                if (!changes.some((c) => c.isIntersecting)) return;
                seen.disconnect();
                void thumbnailOf(entry).then((t) => live && setPicture(t));
            },
            { rootMargin: '200px' }
        );
        seen.observe(element);
        return () => {
            live = false;
            seen.disconnect();
        };
    }, [entry]);

    useEffect(() => {
        const c = canvas.current;
        if (!c || !picture) return;
        c.width = picture.width;
        c.height = picture.height;
        c.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(picture.rgba), picture.width, picture.height), 0, 0);
    }, [picture]);

    return (
        <span ref={box} className='entry-thumbnail'>
            {picture && <canvas ref={canvas} />}
        </span>
    );
}
