# Mortar media libraries in 0.8

The Mortar project owns the media orchestration, software AVC and AAC encoders, ISO BMFF and WebM writers, timeline sampler, mixer, color pipeline, curves and shot analysis. FilmCraft is a design reference. No Craft packages or source trees are linked.

## What actually runs

| Operation | Implementation |
| --- | --- |
| Video and PCM input | Media Foundation on Windows, AVFoundation on macOS and the system GStreamer stack on Linux. Still images use the Rust image crate. |
| MP4 on Windows | Media Foundation sink writer with hardware transforms permitted. Driver choice depends on the system. Mortar falls back to its software writer when initialization fails. |
| Mortar software MP4 | Rust NV12 conversion, AVC baseline with I_PCM blocks for changed regions and zero-motion skips, stereo AAC-LC at 48 kHz, and a streaming MP4 writer with 64-bit media offsets. |
| WebM | Mortar supplies rendered frames and mixed PCM. The system WebCodecs interface supplies VP8 and Opus packets. Mortar interleaves and indexes them in Rust. Requires support for both encoders in the desktop webview. |
| Playback and export | Rust composes layers through wgpu, including NV12 input on compatible Windows decoders, linear-light blending, animation, transitions, glyph surfaces and color tables. Font masks, outlines and boxes are rasterized on the CPU. The same packed layers have a CPU reference path. |
| Other formats | Explicit legacy mode invokes FFmpeg and FFprobe. It uses the older effect pipeline. |

The portable MP4 encoder prioritizes independent decoding and simplicity. Full-motion footage can generate very large files. Mac and Linux request AVC samples from VideoToolbox and the system VA-API encoder respectively. The Rust writer supplies audio and muxing. Unsupported devices fall back to the portable video encoder before the first packet. The accelerated Windows path does not guarantee a particular silicon encoder. The native audio mixer resamples when playback speed changes. Pitch preservation during export is available in legacy mode. That mode does not reproduce the new wheel or speed curves.

## Reproducing the comparison

Run `cargo run --release --manifest-path crates/Cargo.toml -p mortar-codecs --example compare -- OUTPUT_DIR` with an existing temporary directory. This produces raw RGB24 and stereo float PCM reference inputs and separate system and software MP4s. Compare with `ffmpeg -f rawvideo -pix_fmt rgb24 -s 1920x1080 -r 30 -i reference-1080.rgb -f f32le -ar 48000 -ac 2 -i reference-1080.pcm -pix_fmt yuv420p -c:v libx264 -preset veryfast -c:a aac comparison-1080.mp4`. Substitute 3840x2160 and 2160 for the second run.

A short Windows run on the Intel Arc 140T laptop measured these rates including initialization and finalization. The source is a moving bar on a static gradient with a stereo tone. The reference process reads raw files and Mortar generates the same frames in memory. Quality settings and output sizes differ. Use camera footage for production capacity estimates.

| Resolution | Frames | Mortar software FPS / bytes | Windows FPS / bytes | FFmpeg FPS / bytes |
| --- | ---: | ---: | ---: | ---: |
| 1080p | 45 | 32.89 / 9,705,561 | 29.35 / 1,056,780 | 94.52 / 82,329 |
| 2160p | 12 | 30.43 / 14,292,483 | 12.49 / 448,016 | 24.69 / 102,513 |

All six files passed independent decoding with `-v warning -xerror`. The packed Windows test uses a clean library with no FFmpeg cache. The test harness uses a separate FFmpeg binary to generate fixtures and verify output. The automated GPU suite compares alpha blending, masks, transforms, RGB, YUV and LUT sampling against the reference renderer. Platform builds alone do not establish device playback.

## Visual analysis

The indexer measures frame differences at project frame intervals and scores block motion on a 64 by 36 luma grid. It stores boundaries in timeline ticks. The Director ranks shots by motion and optional quality, then prefers matching directions. It keeps the original timeline under the proposed new track. Energy and close-up filters are heuristics. A named Chorus marker is more reliable than inferring a chorus from loudness. The linter reports other sequence issues even if the assembled track is continuous. The assistant does not guarantee arbitrary natural-language visual search.

On-demand vision uses up to twelve 192 by 108 thumbnails per request. No vision call is needed for local motion ordering. Cached tags travel with the saved project. The project style summary records selected manual changes, accepted/rejected counts and accepted impact and beat settings.
