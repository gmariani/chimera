/*
 * A small API over FFmpeg's decoders for Flash's video codecs, for the browser
 * (see build.sh). The FLV container is read in TypeScript (src/formats/flv);
 * this only decodes the frames it hands over, to RGBA.
 *
 * Built with build.sh into src/formats/flv/flash-video-wasm/flash-video.mjs.
 */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <emscripten/emscripten.h>
#include "libavcodec/avcodec.h"
#include "libavutil/log.h"

/** Pictures past this many pixels aren't decoded: the same limit as the app's (src/core/limits.ts). */
#define MAX_PIXELS (1 << 26)

typedef struct {
    AVCodecContext *codec;
    AVPacket *packet;
    AVFrame *frame;
    int have;
} Decoder;

/**
 * A decoder for an FLV codec, by FLV's number for it: 2 Sorenson Spark, 3 Screen
 * Video, 4 VP6, 5 VP6 with alpha, 6 Screen Video 2. For VP6, `extradata` is the
 * byte FLV puts before each frame: how many pixels to crop from the right and
 * the bottom, 4 bits each.
 */
EMSCRIPTEN_KEEPALIVE Decoder *video_open(int flv_codec, const uint8_t *extradata, int extradata_size) {
    enum AVCodecID id;
    switch (flv_codec) {
    case 2: id = AV_CODEC_ID_FLV1; break;
    case 3: id = AV_CODEC_ID_FLASHSV; break;
    case 4: id = AV_CODEC_ID_VP6F; break;
    case 5: id = AV_CODEC_ID_VP6A; break;
    case 6: id = AV_CODEC_ID_FLASHSV2; break;
    default: return NULL;
    }
    // FFmpeg's complaints about a damaged frame would go to the browser's console: the reader says what's wrong instead.
    av_log_set_level(AV_LOG_QUIET);
    const AVCodec *codec = avcodec_find_decoder(id);
    if (!codec) return NULL;
    Decoder *d = calloc(1, sizeof(Decoder));
    d->codec = avcodec_alloc_context3(codec);
    d->codec->max_pixels = MAX_PIXELS;
    if (extradata_size > 0) {
        d->codec->extradata = av_mallocz(extradata_size + AV_INPUT_BUFFER_PADDING_SIZE);
        memcpy(d->codec->extradata, extradata, extradata_size);
        d->codec->extradata_size = extradata_size;
    }
    if (avcodec_open2(d->codec, codec, NULL) < 0) {
        avcodec_free_context(&d->codec);
        free(d);
        return NULL;
    }
    d->packet = av_packet_alloc();
    d->frame = av_frame_alloc();
    return d;
}

/** Forget the frames before, to decode from a keyframe. */
EMSCRIPTEN_KEEPALIVE void decoder_flush(Decoder *d) {
    avcodec_flush_buffers(d->codec);
    d->have = 0;
}

EMSCRIPTEN_KEEPALIVE void decoder_close(Decoder *d) {
    if (!d) return;
    av_frame_free(&d->frame);
    av_packet_free(&d->packet);
    avcodec_free_context(&d->codec);
    free(d);
}

/** Decodes one frame's data: 1 for a picture, 0 for none, negative on error. */
EMSCRIPTEN_KEEPALIVE int video_decode(Decoder *d, const uint8_t *data, int size, int key) {
    av_packet_unref(d->packet);
    if (av_new_packet(d->packet, size) < 0) return -1;
    memcpy(d->packet->data, data, size);
    if (key) d->packet->flags |= AV_PKT_FLAG_KEY;
    int r = avcodec_send_packet(d->codec, d->packet);
    if (r < 0) return r;
    av_frame_unref(d->frame);
    r = avcodec_receive_frame(d->codec, d->frame);
    if (r == AVERROR(EAGAIN)) return 0;
    if (r < 0) return r;
    d->have = 1;
    return 1;
}

/** The last picture's size, or 0 when there's none. */
EMSCRIPTEN_KEEPALIVE int video_width(Decoder *d) { return d->have ? d->frame->width : 0; }
EMSCRIPTEN_KEEPALIVE int video_height(Decoder *d) { return d->have ? d->frame->height : 0; }

static uint8_t clamp(int v) {
    return v < 0 ? 0 : v > 255 ? 255 : v;
}

/**
 * The last picture as RGBA, width × height × 4 bytes. Sorenson's and VP6's YUV as
 * BT.601 at studio range (Y from 16 to 235), each chroma sample for its 2 × 2
 * pixels, as FFmpeg's own conversion does by default; VP6's alpha as it is;
 * Screen Video's BGR as it is. Returns 0, or -1 for a picture of another kind.
 */
EMSCRIPTEN_KEEPALIVE int video_rgba(Decoder *d, uint8_t *rgba) {
    const AVFrame *f = d->frame;
    if (!d->have) return -1;
    if (f->format == AV_PIX_FMT_BGR24) {
        for (int y = 0; y < f->height; y++) {
            const uint8_t *in = f->data[0] + y * f->linesize[0];
            uint8_t *out = rgba + (size_t)y * f->width * 4;
            for (int x = 0; x < f->width; x++) {
                out[x * 4] = in[x * 3 + 2];
                out[x * 4 + 1] = in[x * 3 + 1];
                out[x * 4 + 2] = in[x * 3];
                out[x * 4 + 3] = 255;
            }
        }
        return 0;
    }
    if (f->format != AV_PIX_FMT_YUV420P && f->format != AV_PIX_FMT_YUVA420P) return -1;
    const int alpha = f->format == AV_PIX_FMT_YUVA420P;
    for (int y = 0; y < f->height; y++) {
        const uint8_t *ys = f->data[0] + y * f->linesize[0];
        const uint8_t *us = f->data[1] + (y >> 1) * f->linesize[1];
        const uint8_t *vs = f->data[2] + (y >> 1) * f->linesize[2];
        const uint8_t *as = alpha ? f->data[3] + y * f->linesize[3] : NULL;
        uint8_t *out = rgba + (size_t)y * f->width * 4;
        for (int x = 0; x < f->width; x++) {
            const int c = (ys[x] - 16) * 298;
            const int u = us[x >> 1] - 128;
            const int v = vs[x >> 1] - 128;
            out[x * 4] = clamp((c + 409 * v + 128) >> 8);
            out[x * 4 + 1] = clamp((c - 100 * u - 208 * v + 128) >> 8);
            out[x * 4 + 2] = clamp((c + 516 * u + 128) >> 8);
            out[x * 4 + 3] = as ? as[x] : 255;
        }
    }
    return 0;
}
