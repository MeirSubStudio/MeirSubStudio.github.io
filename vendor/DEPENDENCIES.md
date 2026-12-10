# Browser dependencies

- JASSUB 1.8.8 (MIT wrapper; individual component notices in `jassub/COPYRIGHT`). Release: https://github.com/ThaUnknown/jassub/tree/1.8.8 ; package: https://www.npmjs.com/package/jassub/v/1.8.8 . The packaged production JavaScript, worker, WASM and default font are unmodified.
- @ffmpeg/ffmpeg 0.12.15 browser wrapper (MIT). Release source: https://github.com/ffmpegwasm/ffmpeg.wasm ; package: https://www.npmjs.com/package/@ffmpeg/ffmpeg/v/0.12.15 . The unmodified module wrapper and worker are served by the site.
- @ffmpeg/core 0.12.10 single-thread ESM (first use downloads JavaScript and WASM from the pinned jsDelivr path, not included here). Project: https://github.com/ffmpegwasm/ffmpeg.wasm ; package: https://www.npmjs.com/package/@ffmpeg/core/v/0.12.10 . The worker processes media on the device; the CDN gets asset download requests, not the media or AI keys.
