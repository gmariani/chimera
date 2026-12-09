import type { AudioClip } from '../../core/types';
import { mpegFrame } from '../mp3/frame';
import { decodeSwfAdpcm } from '../swf/assets';
import { decodeNellymoser } from '../swf/nellymoser';
import { wav } from '../westwood/adpcm';

/** FLV's sound formats, by number ("SoundFormat"). */
export const SOUND_FORMATS: Record<number, string> = {
    0: 'PCM (as the computer keeps it)',
    1: 'ADPCM (Flash’s)',
    2: 'MP3',
    3: 'PCM (little-endian)',
    4: 'Nellymoser, 16 kHz mono',
    5: 'Nellymoser, 8 kHz mono',
    6: 'Nellymoser',
    7: 'G.711 A-law',
    8: 'G.711 µ-law',
    9: 'reserved',
    10: 'AAC',
    11: 'Speex',
    14: 'MP3, 8 kHz',
    15: 'the device’s own',
};

export const SOUND_RATES = [5512, 11025, 22050, 44100];

/** A sound tag's rate: the 2 bits for it, except where the format has its own (Nellymoser's two, G.711, Speex). */
export function soundRate(flags: number): number {
    const format = flags >> 4;
    if (format === 4 || format === 11) return 16000;
    if (format === 5 || format === 7 || format === 8 || format === 14) return 8000;
    return SOUND_RATES[(flags >> 2) & 3];
}

export interface SoundPart {
    /** The tag's first byte: format, rate, size and channels. */
    flags: number;
    data: Uint8Array;
    /** AAC: 0 for the configuration, 1 for a frame. */
    aacType?: number;
}

/** The sound, as a file to play and to save: MP3 and AAC as they are (AAC framed as ADTS), the rest made a WAV file. */
export function soundOf(parts: SoundPart[], seconds: number): { clip: AudioClip; ext: string } | { why: string } {
    const flags = parts[0].flags;
    const format = flags >> 4;
    const rate = soundRate(flags);
    const sixteen = (flags & 2) !== 0;
    const channels = flags & 1 ? 2 : 1;
    const join = (list: Uint8Array[]) => {
        const out = new Uint8Array(list.reduce((n, p) => n + p.length, 0));
        let o = 0;
        for (const p of list) out.set(p, (o += p.length) - p.length);
        return out;
    };
    const pcm = (samples: Int16Array, sampleRate: number, ch: number) => ({
        clip: { wav: wav(samples, sampleRate, ch), sampleRate, channels: ch, bits: 16, seconds: samples.length / ch / sampleRate },
        ext: 'wav',
    });
    switch (format) {
        case 2:
        case 14: {
            const data = join(parts.map((p) => p.data));
            const first = mpegFrame(data, 0);
            if (!first) return { why: 'its MP3 frames don’t start where its first sound tag does' };
            return { clip: { wav: data, mime: 'audio/mpeg', sampleRate: first.rate, channels: first.channels, bits: 16, seconds }, ext: 'mp3' };
        }
        case 0:
        case 3: {
            // FFmpeg reads "as the computer keeps it" as little-endian, as nearly every computer that wrote FLV kept it.
            const data = join(parts.map((p) => p.data));
            if (!sixteen) return { clip: { wav: wav(data, rate, channels), sampleRate: rate, channels, bits: 8, seconds: data.length / channels / rate }, ext: 'wav' };
            const samples = new Int16Array(data.length >> 1);
            for (let i = 0; i < samples.length; i++) samples[i] = ((data[i * 2] | (data[i * 2 + 1] << 8)) << 16) >> 16;
            return pcm(samples, rate, channels);
        }
        case 1: {
            // Each tag starts its own ADPCM: its code size, then packets.
            const decoded = parts.map((p) => decodeSwfAdpcm(p.data, channels));
            const samples = new Int16Array(decoded.reduce((n, d) => n + d.length, 0));
            let o = 0;
            for (const d of decoded) samples.set(d, (o += d.length) - d.length);
            return pcm(samples, rate, channels);
        }
        case 4:
        case 5:
        case 6:
            return pcm(decodeNellymoser(join(parts.map((p) => p.data))), rate, 1);
        case 7:
        case 8: {
            const data = join(parts.map((p) => p.data));
            const samples = Int16Array.from(data, format === 7 ? alaw : ulaw);
            return pcm(samples, rate, channels);
        }
        case 10: {
            const config = parts.find((p) => p.aacType === 0);
            if (!config || config.data.length < 2) return { why: 'its AAC has no configuration before its frames' };
            const object = config.data[0] >> 3;
            const frequency = ((config.data[0] & 7) << 1) | (config.data[1] >> 7);
            const ch = (config.data[1] >> 3) & 15;
            if (object < 1 || object > 4 || frequency > 12) return { why: `its AAC is of a kind (object type ${object}) a browser doesn’t play from ADTS` };
            const frames = parts.filter((p) => p.aacType === 1);
            const out: Uint8Array[] = [];
            for (const f of frames) {
                const n = f.data.length + 7;
                out.push(Uint8Array.of(0xff, 0xf1, ((object - 1) << 6) | (frequency << 2) | (ch >> 2), ((ch & 3) << 6) | (n >> 11), (n >> 3) & 0xff, ((n & 7) << 5) | 0x1f, 0xfc), f.data);
            }
            const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
            return { clip: { wav: join(out), mime: 'audio/aac', sampleRate: rates[frequency], channels: ch || 2, bits: 16, seconds }, ext: 'aac' };
        }
        default:
            return { why: `its sound is ${SOUND_FORMATS[format] ?? `format ${format}`}, which isn’t played here` };
    }
}

/** G.711 A-law, as ITU-T G.711 gives it. */
export function alaw(v: number): number {
    v ^= 0x55;
    const exponent = (v >> 4) & 7;
    let m = ((v & 15) << 4) + 8;
    if (exponent) m = (m + 0x100) << (exponent - 1);
    return v & 0x80 ? m : -m;
}

/** G.711 µ-law. */
export function ulaw(v: number): number {
    v = ~v & 0xff;
    const m = ((((v & 15) << 3) + 0x84) << ((v >> 4) & 7)) - 0x84;
    return v & 0x80 ? -m : m;
}
