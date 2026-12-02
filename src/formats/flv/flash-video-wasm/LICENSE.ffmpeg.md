# FFmpeg's Flash video decoders

`flash-video.mjs` contains FFmpeg's decoders for Sorenson Spark (`flv`), On2 VP6
as Flash keeps it (`vp6f`, `vp6a`) and Flash Screen Video 1 and 2 (`flashsv`,
`flashsv2`), with the parts of libavcodec and libavutil they need, compiled to
WebAssembly by `wasm/flash-video/build.sh` from the FFmpeg release named in that
script, unchanged, with `wasm/flash-video/wrapper.c`. Screen Video uses zlib, as
Emscripten's port builds it (zlib license).

FFmpeg is licensed under the GNU Lesser General Public License, version 2.1 or
later: https://ffmpeg.org/legal.html. Its source is at https://ffmpeg.org/releases/.
zlib is by Jean-loup Gailly and Mark Adler, under the zlib license: https://zlib.net/zlib_license.html.
