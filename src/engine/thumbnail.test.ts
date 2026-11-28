import { describe, expect, it } from 'vitest';
import { FORMATS } from '../formats';
import { samples } from '../testing/samples';
import { sound, thumbnail } from './thumbnail';

const format = (id: string) => FORMATS.find((f) => f.id === id)!;
const sample = (name: string) => samples().find((s) => s.name === name)!.data;

describe('thumbnails', () => {
    it('shrinks a picture to fit, each pixel the average of those it covers', async () => {
        // The sample is 64 × 64, each pixel (x × 4, y × 4, 255 − (x + y) × 2).
        const t = (await thumbnail(sample('png-rgb.png'), format('png'), 'p.png', 32))!;
        expect([t.width, t.height]).toEqual([32, 32]);
        // Thumbnail pixel (0, 0) covers pixels 0 and 1 each way: their average is (2, 2, 253).
        expect([...t.rgba.subarray(0, 4)]).toEqual([2, 2, 253, 255]);
        // And (31, 31) covers 62 and 63 each way: blues of 7, 5, 5 and 3.
        const last = (31 * 32 + 31) * 4;
        expect([...t.rgba.subarray(last, last + 4)]).toEqual([250, 250, 5, 255]);
    });

    it('keeps a small picture its size', async () => {
        const t = (await thumbnail(sample('png-rgb.png'), format('png'), 'p.png', 100))!;
        expect([t.width, t.height]).toEqual([64, 64]);
    });

    it('makes none for a format with no picture of its own, or bytes that don’t read', async () => {
        expect(await thumbnail(sample('png-rgb.png'), format('zip'), 'p.zip', 40)).toBeNull();
        expect(await thumbnail(sample('png-rgb.png').slice(0, 20), format('png'), 'p.png', 40)).toBeNull();
    });
});

describe('sounds to play from a list', () => {
    const riff = (b: Uint8Array) => String.fromCharCode(...b.subarray(0, 4)) + String.fromCharCode(...b.subarray(8, 12));
    it('gives a sound file’s sound as WAV, and MP3 as it is', async () => {
        expect(riff((await sound(sample('wav-pcm8.wav'), format('wav'), 'a.wav'))!.wav)).toBe('RIFFWAVE');
        expect(riff((await sound(sample('voc-pcm8.voc'), format('voc'), 'a.voc'))!.wav)).toBe('RIFFWAVE');
        expect(await sound(sample('mp3-id3v24.mp3'), format('mp3'), 'a.mp3')).toMatchObject({ mime: 'audio/mpeg' });
    });

    it('renders music to play', async () => {
        expect(riff((await sound(sample('music.mid'), format('midi'), 'a.mid'))!.wav)).toBe('RIFFWAVE');
    });

    it('gives none for a format with no sound, or bytes that don’t read', async () => {
        expect(await sound(sample('png-rgb.png'), format('png'), 'p.png')).toBeNull();
        expect(await sound(sample('wav-pcm8.wav').slice(0, 10), format('wav'), 'a.wav')).toBeNull();
    });
});
