import { describe, expect, it } from 'vitest';
import type { Companion } from '../../core/types';
import { spriteZip, zipArchive } from '../../testing/samples';
import zip from '../zip';
import spriteMeta from './sprite-meta';

const files = () => zip.parse(spriteZip(), { name: 'sprite.zip', names: [] }).entries!;
const file = (name: string) => files().find((e) => e.name === name)!.data;
const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const findIn =
    (list: { name: string; data: Uint8Array }[]) =>
    (name: string): Companion[] =>
        list.filter((f) => f.name.toLowerCase() === name.toLowerCase()).map((f) => ({ data: f.data, source: 'sprite.zip' }));
const at = (rgba: Uint8Array, width: number, x: number, y: number) => [...rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];

describe('a sprite’s frames in a ZIP', () => {
    it('plays them as an animation, each frame put back in its place', () => {
        const r = zip.parse(spriteZip(), { name: 'sprite.zip', names: [] });
        expect(r.warnings).toEqual([]);
        expect(r.summary).toContainEqual(['Animation', '3 frames of 32 × 24, played at 15 a second']);
        const video = r.preview?.kind === 'stack' ? r.preview.items[0].preview : null;
        if (video?.kind !== 'video') throw new Error('expected an animation');
        const frame = video.frame(2);
        if (!('rgba' in frame)) throw new Error('expected RGBA');
        // The disc's middle is drawn, in the last frame's color (the sample writes it blue, green, red, as TGA stores it); the corner is see-through.
        expect(at(frame.rgba, 32, 16, 12)).toEqual([250, 200, 40, 255]);
        expect(at(frame.rgba, 32, 0, 0)).toEqual([0, 0, 0, 0]);
        // The first frame is the smallest disc: 3 pixels out from the middle is outside it.
        const first = video.frame(0);
        if (!('rgba' in first)) throw new Error('expected RGBA');
        expect(at(first.rgba, 32, 16, 12)[3]).toBe(255);
        expect(at(first.rgba, 32, 16, 16)[3]).toBe(0);
    });

    it('says when a frame’s placement doesn’t fit its picture', () => {
        const list = files().map((e) => ({ name: e.name!, data: e.data }));
        list.find((f) => f.name === 'disc-0001.meta')!.data = latin1('{"size":[32,24],"crop":[0,0,5,5]}');
        const r = zip.parse(zipArchive(list), { name: 'sprite.zip', names: [] });
        expect(r.warnings).toEqual(['1 frame’s placement doesn’t fit: disc-0001.meta: its crop box is 5 × 5, but the picture beside it is 12 × 12.']);
    });
});

describe('a frame’s placement (.meta)', () => {
    it('draws its picture in its place, when the TGA beside it is to be found', () => {
        const r = spriteMeta.parse(file('disc-0000.meta'), { name: 'disc-0000.meta', names: [], find: findIn([{ name: 'disc-0000.tga', data: file('disc-0000.tga') }]) });
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual([
            ['Frame', '32 × 24'],
            ['Picture', '6 × 6, at 13, 9'],
        ]);
        expect(r.fields[0].children!.flatMap((f) => f.children!.map((c) => `${c.name} ${c.value}`))).toEqual(['Frame width 32', 'Frame height 24', 'Left 13', 'Top 9', 'Right 19', 'Bottom 15']);
        const picture = r.preview?.kind === 'picture' ? r.preview : null;
        expect(picture && at(picture.rgba, 32, 16, 12)).toEqual([250, 120, 40, 255]);
    });

    it('asks for its picture when it isn’t to be found, and says when the box doesn’t fit', () => {
        const alone = spriteMeta.parse(file('disc-0000.meta'), { name: 'disc-0000.meta', names: [], find: () => [] });
        expect(alone.wanted).toBe('Open disc-0000.tga as well (the TGA beside it in its ZIP) to see the frame in its place.');
        const outside = spriteMeta.parse(latin1('{"size":[10,10],"crop":[5,5,12,9]}'), { name: 'x.meta', names: [] });
        expect(outside.warnings).toEqual(['Its crop box (5, 5 to 12, 9) runs outside the 10 × 10 frame.']);
        expect(() => spriteMeta.parse(latin1('{"size":[10,10]}'), { name: 'x.meta', names: [] })).toThrow(/^This isn’t a sprite frame’s placement/);
    });
});
