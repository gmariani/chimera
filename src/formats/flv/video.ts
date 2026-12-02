import { checkPixels } from '../../core/limits';
import type { VideoFrame } from '../../core/types';
import type { FlashVideoWasm } from './flash-video-wasm/flash-video.mjs';

/** A frame as FLV keeps it: the bytes the decoder takes, whether it's a key frame, and when it's shown (ms). */
export interface Frame {
    data: Uint8Array;
    key: boolean;
    /** When it's shown: its tag's time, plus H.264's composition time. */
    time: number;
}

/** The last key frame at or before `i`, so decoding can start there. */
function keyBefore(frames: Frame[], i: number): number {
    for (let k = i; k > 0; k--) if (frames[k].key) return k;
    return 0;
}

/**
 * Sorenson Spark, VP6 and Screen Video, decoded by FFmpeg's decoders (WebAssembly). In order it decodes one frame a
 * call; anywhere else it starts again from the last key frame before.
 */
export class WasmPlayer {
    private decoder: number;
    private last = -1;
    private input = 0;
    private inputSize = 0;
    private picture: VideoFrame | null = null;

    constructor(
        private readonly wasm: FlashVideoWasm,
        codec: number,
        extradata: Uint8Array,
        private readonly frames: Frame[]
    ) {
        const at = wasm._malloc(Math.max(1, extradata.length));
        wasm.HEAPU8.set(extradata, at);
        this.decoder = wasm._video_open(codec, at, extradata.length);
        wasm._free(at);
        if (!this.decoder) throw new Error('FFmpeg’s decoder for it couldn’t be started.');
    }

    /** Decodes frame `i`; with `picture`, returns it as RGBA (the last picture when this frame gave none). */
    private decode(i: number, picture: boolean): VideoFrame | null {
        const f = this.frames[i];
        if (f.data.length > this.inputSize) {
            if (this.input) this.wasm._free(this.input);
            this.inputSize = f.data.length;
            this.input = this.wasm._malloc(this.inputSize);
        }
        this.wasm.HEAPU8.set(f.data, this.input);
        const r = this.wasm._video_decode(this.decoder, this.input, f.data.length, f.key ? 1 : 0);
        this.last = i;
        if (r !== 1 || !picture) return r === 1 ? null : this.picture;
        const width = this.wasm._video_width(this.decoder);
        const height = this.wasm._video_height(this.decoder);
        const size = checkPixels(width, height, 'A frame') * 4;
        const out = this.wasm._malloc(size);
        try {
            if (this.wasm._video_rgba(this.decoder, out) < 0) return this.picture;
            this.picture = { rgba: this.wasm.HEAPU8.slice(out, out + size), width, height };
        } finally {
            this.wasm._free(out);
        }
        return this.picture;
    }

    frame(i: number): VideoFrame {
        if (i !== this.last + 1 || this.last < 0) {
            const start = keyBefore(this.frames, i);
            this.wasm._decoder_flush(this.decoder);
            this.picture = null;
            for (let k = start; k < i; k++) this.decode(k, false);
        }
        const p = this.decode(i, true);
        if (!p) throw new Error(`Frame ${i + 1} couldn’t be decoded, nor any before it since the last key frame.`);
        // A copy each time: the page takes it over, and the last picture is kept for a frame that gives none.
        return 'rgba' in p ? { rgba: p.rgba.slice(), width: p.width, height: p.height } : p;
    }
}

/** Frames decoded ahead of the one asked for, at most: H.264 can show a frame later than it's stored. */
const LOOKAHEAD = 32;

/**
 * H.264, decoded by the browser (WebCodecs). Frames are stored in the order they're decoded, which with B-frames isn't
 * the order they're shown: `frames` is in decoding order, and each call asks for one in showing order.
 */
export class AvcPlayer {
    private decoder: VideoDecoder | null = null;
    /** The last frame (in decoding order) handed to the decoder. */
    private fed = -1;
    private shown = new Map<number, globalThis.VideoFrame>();
    private waiting: (() => void) | null = null;
    private failed: Error | null = null;
    /** Showing order: indexes into `frames`. */
    private readonly order: number[];

    constructor(
        private readonly config: VideoDecoderConfig,
        private readonly frames: Frame[]
    ) {
        this.order = frames.map((_, i) => i).sort((a, b) => frames[a].time - frames[b].time || a - b);
    }

    private start(from: number) {
        this.decoder?.close();
        for (const f of this.shown.values()) f.close();
        this.shown.clear();
        this.failed = null;
        this.decoder = new VideoDecoder({
            output: (f) => {
                this.shown.set(f.timestamp, f);
                this.waiting?.();
            },
            error: (e) => {
                this.failed = e instanceof Error ? e : new Error(String(e));
                this.waiting?.();
            },
        });
        this.decoder.configure(this.config);
        this.fed = from - 1;
    }

    private feed() {
        const f = this.frames[++this.fed];
        // Timestamps in microseconds, each frame's own, to know it when it comes out.
        this.decoder!.decode(new EncodedVideoChunk({ type: f.key ? 'key' : 'delta', timestamp: this.fed, data: f.data }));
    }

    private next(): Promise<void> {
        return new Promise((resolve) => {
            this.waiting = () => ((this.waiting = null), resolve());
            setTimeout(() => this.waiting?.(), 250);
        });
    }

    async frame(i: number): Promise<VideoFrame> {
        if (typeof VideoDecoder === 'undefined') throw new Error('This browser can’t decode H.264 here (it has no WebCodecs).');
        const want = this.order[i];
        if (!this.decoder || this.decoder.state === 'closed' || (want <= this.fed && !this.shown.has(want)) || want > this.fed + LOOKAHEAD) this.start(keyBefore(this.frames, want));
        let flushed = false;
        while (!this.shown.has(want)) {
            if (this.failed) throw new Error(`The browser couldn’t decode frame ${i + 1}: ${this.failed.message}`);
            if (this.fed < Math.min(this.frames.length - 1, want + LOOKAHEAD)) {
                this.feed();
                if (this.decoder!.decodeQueueSize > 4) await this.next();
                continue;
            }
            if (!flushed) {
                // Everything it needs is in: what's still held back comes out with a flush (after which only a key frame can follow).
                await this.next();
                if (this.shown.has(want)) break;
                await this.decoder!.flush();
                flushed = true;
                this.fed = Number.MAX_SAFE_INTEGER;
                continue;
            }
            throw new Error(`The browser gave no picture for frame ${i + 1}.`);
        }
        const f = this.shown.get(want)!;
        // Frames shown before this one aren't needed again in order.
        for (const [k, other] of this.shown)
            if (this.frames[k].time < this.frames[want].time) {
                other.close();
                this.shown.delete(k);
            }
        const canvas = new OffscreenCanvas(f.displayWidth, f.displayHeight);
        const context = canvas.getContext('2d')!;
        context.drawImage(f, 0, 0);
        const rgba = new Uint8Array(context.getImageData(0, 0, f.displayWidth, f.displayHeight).data.buffer);
        return { rgba, width: f.displayWidth, height: f.displayHeight };
    }
}
