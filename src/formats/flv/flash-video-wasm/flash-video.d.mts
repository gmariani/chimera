/** The WebAssembly build of FFmpeg's Flash video decoders (wasm/flash-video/build.sh). Pointers are offsets into HEAPU8. */
export interface FlashVideoWasm {
    HEAPU8: Uint8Array;
    _malloc(size: number): number;
    _free(pointer: number): void;
    /** A decoder for FLV's codec 2 (Sorenson Spark), 3 (Screen Video), 4 (VP6), 5 (VP6 with alpha) or 6 (Screen Video 2); 0 if it can't be made. */
    _video_open(codec: number, extradata: number, extradataSize: number): number;
    /** 1 for a picture, 0 for none, negative on error. `key` is 1 for a key frame. */
    _video_decode(decoder: number, data: number, size: number, key: number): number;
    /** The last picture's size, 0 when there's none. */
    _video_width(decoder: number): number;
    _video_height(decoder: number): number;
    /** Writes the last picture as RGBA (width × height × 4 bytes); 0, or negative for a picture it can't convert. */
    _video_rgba(decoder: number, rgba: number): number;
    _decoder_flush(decoder: number): void;
    _decoder_close(decoder: number): void;
}

export default function createFlashVideo(): Promise<FlashVideoWasm>;
