#!/usr/bin/env bash
# Builds FFmpeg's decoders for Flash's video codecs (and nothing else) to
# WebAssembly, with wrapper.c, into src/formats/flv/flash-video-wasm/flash-video.mjs:
# one ES module with the .wasm inside it, loaded only when an FLV's video is
# shown. It holds Sorenson Spark (Flash's H.263, "flv"), On2 VP6 as Flash keeps
# it (vp6f) and with an alpha channel (vp6a), and Screen Video 1 and 2
# (flashsv, flashsv2, which need zlib: Emscripten's port of it).
#
# H.264 isn't here: the browser's own decoder plays it (WebCodecs).
#
# Needs Docker: it runs Emscripten's official image.
set -euo pipefail

FFMPEG_VERSION=7.1
EMSDK_IMAGE=emscripten/emsdk:3.1.74

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
build="$here/build"
src="$build/ffmpeg-$FFMPEG_VERSION"
out="$repo/src/formats/flv/flash-video-wasm"
mkdir -p "$build" "$out"

if [ ! -d "$src" ]; then
    # ffmpeg.org's release, or the same tag from its GitHub mirror.
    if curl -fsSL --retry 3 "https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz" -o "$build/ffmpeg.tar.xz"; then
        tar -xJf "$build/ffmpeg.tar.xz" -C "$build"
    else
        curl -fsSL --retry 3 "https://github.com/FFmpeg/FFmpeg/archive/refs/tags/n$FFMPEG_VERSION.tar.gz" -o "$build/ffmpeg.tar.gz"
        tar -xzf "$build/ffmpeg.tar.gz" -C "$build"
        mv "$build/FFmpeg-n$FFMPEG_VERSION" "$src"
    fi
fi

inner=$(cat <<SCRIPT
set -euo pipefail
export EM_CACHE=/src/build/emcache
cd /src/build/ffmpeg-$FFMPEG_VERSION
if ! grep -q '^CONFIG_FLASHSV2_DECODER=yes' ffbuild/config.mak 2>/dev/null; then
    # Fetches Emscripten's zlib port, for configure's check and the link.
    embuilder build zlib
    emconfigure ./configure \
        --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib --nm=emnm \
        --target-os=none --arch=x86_32 --enable-cross-compile \
        --disable-everything --disable-programs --disable-doc --disable-network \
        --disable-avdevice --disable-avformat --disable-avfilter --disable-swresample --disable-swscale \
        --disable-pthreads --disable-asm --disable-inline-asm --disable-x86asm \
        --disable-runtime-cpudetect --disable-autodetect --disable-debug --enable-zlib \
        --enable-decoder=flv --enable-decoder=vp6f --enable-decoder=vp6a --enable-decoder=flashsv --enable-decoder=flashsv2 \
        --extra-cflags='-O3 -sUSE_ZLIB=1' --extra-ldflags='-sUSE_ZLIB=1'
fi
emmake make -j\$(nproc) libavcodec/libavcodec.a libavutil/libavutil.a
emcc -O3 -I. /src/wrapper.c libavcodec/libavcodec.a libavutil/libavutil.a -sUSE_ZLIB=1 \
    -s MODULARIZE=1 -s EXPORT_ES6=1 -s EXPORT_NAME=createFlashVideo -s SINGLE_FILE=1 \
    -s ENVIRONMENT=web,worker -s ALLOW_MEMORY_GROWTH=1 -s FILESYSTEM=0 \
    -s EXPORTED_FUNCTIONS=_malloc,_free,_video_open,_video_decode,_video_width,_video_height,_video_rgba,_decoder_flush,_decoder_close \
    -s EXPORTED_RUNTIME_METHODS=HEAPU8 \
    -o /out/flash-video.mjs
SCRIPT
)

docker run --rm -u "$(id -u):$(id -g)" -v "$here:/src" -v "$out:/out" "$EMSDK_IMAGE" bash -c "$inner"
cp "$here/LICENSE.ffmpeg.md" "$out/"
echo "Built $out/flash-video.mjs ($(du -h "$out/flash-video.mjs" | cut -f1))"
