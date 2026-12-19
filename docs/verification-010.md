# Mortar 0.10.0 verification

[Source 2ea840a](https://github.com/brickbrick-holdings/brickbrick-mortar/commit/2ea840a8778eb0428873ceb07e97408ffc8709f0) · [Cross-platform builds](https://github.com/brickbrick-holdings/brickbrick-mortar/actions/runs/50553277755) · [Downloads](https://github.com/brickbrick-holdings/brickbrick-mortar/releases/tag/v0.10.0)

The packaged Windows x64 executable passed the release checks for 0.10.0. It presented 90 distinct frames over three seconds at each preview resolution, with zero React root commits. Throughput improved from 5.62 to 30 fps at Full on this fixture. For fast jumps, use half or quarter preview.

## Windows x64 playback

The Windows x64 binary from the package workflow ran with a fresh library and WebView2 profile on an Intel Arc 140T with Vulkan. The ten-second H.264 fixture has 1920 x 1080 pixels, 30 frames per second, an eight-frame GOP, a grade and a second visual layer containing a title. The viewport was at 100% with explicit proxies off.

The test counts distinct frame numbers submitted to the Program canvas during a three-second window after half a second of preroll. It checks the React commit counter across that interval. This measures submission to the canvas. It cannot measure physical scanout. The release minimum is 28 fps at Full and 30 fps at each reduced setting, with zero root commits.

| Preview | Distinct frames | fps | Root commits | Longest interval | Six seeks after playback |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1920 x 1080 | 90 | 30.0 | 0 | 42.2 ms | 35.4 to 69.6 ms |
| 960 x 540 | 90 | 30.0 | 0 | 41.8 ms | 0.3 to 0.6 ms |
| 480 x 270 | 90 | 30.0 | 0 | 41.3 ms | 0.3 to 0.6 ms |

The seek timer runs from ruler pointer-down to the first canvas presentation at the requested frame, allowing one frame for coordinate rounding. Six jumps target frames 127, 162, 139, 254, 221 and 279. Half and quarter each have a 25 ms maximum. A separate fresh-profile run repeats those jumps before playback and requires a new monitor render for every jump. Source indexing may already have finished at this point.

First-use jumps took 9.9 to 13.8 ms at half and 8.3 to 13.2 ms at quarter. All twelve required new monitor renders. After playback the reduced previews served all twelve jumps from the browser cache. Full resolution required fresh renders for all six jumps. The 25 ms limit applies only to the reduced settings.

The [previous candidate](https://github.com/brickbrick-holdings/brickbrick-mortar/blob/2b55922f8f11651f32dd3388396d66adf9b5c08f/docs/verification-010.md) recorded 5.62 fps at Full. An earlier development build had an intermittent run with 88 frames at half and one root commit at Full and at half. The local rebuild of 2ea840a and the final CI package both passed all three playback modes. The table reports the CI executable only.

Windows keeps packed NV12 video through the GPU and sends the result through read-only [WebView2 shared buffers](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_17) where available. Windows skips unwanted timestamps before touching the pixel buffer. A 1080p NV12 frame occupies 3,110,400 bytes, compared with 8,294,400 for RGBA. macOS copies packed BGRA rows and leaves the channel swap to the compositor. The fallback binary IPC uses the same format. WebGL2 converts to RGB and performs the split comparison. A 2D canvas can display the RGBA path without WebGL2. Fit uses the monitor width and device pixel ratio with aligned dimensions.

The worker synchronizes an edit snapshot, speculates two frames in the shuttle direction and retains up to eight composites. The browser cache holds up to 256 MiB on devices reporting 8 GiB or more and 128 MiB otherwise. During reduced forward playback it can use spare transfers to fill up to eight seconds ahead. Cache updates are limited to four per second while playing.

Windows can also index a bounded window of constant-cadence source frames in a temporary half-resolution file. The combined limit is 256 MiB, about 11.5 seconds of 1080p30 at half resolution. Full 1080p preview and export continue to read original pixels. Long clips, unsupported formats, changing cadence, early seeks during indexing, additional sources and large scale changes may require a full decoder seek. The figures above do not guarantee a 25 ms response for those cases.

## Editor and rendering checks

* On the 500-clip sequence the median was 8.4 ms and the maximum was 8.7 ms against a 16.6 ms limit. The test recorded 0 root commits and 0 px drift. The jump handler took 5.3 ms.
* The packaged smoke test exercises all nine keyframe controls, mask position, width and feather pixels, invalid curve rejection, graph knot and tangent drags, undo and redo. It verifies V, C, B, Y, U, R, I, O, J, K, L, Shift+D, Shift+Z and Ctrl+Y. Mean absolute RGB differences between WebGL2 and the 2D fallback were 0.75 and 1.00 code values across the two comparisons.
* RGB, luma and HSL controls run in the shader. The 256-step grayscale fixture required over 230 distinct levels, no reversal, no adjacent step above two and agreement with the CPU within one code value. The colored HSL fixture allows two. Multi-pass intermediate surfaces use Rgba16Float. Imported cubes and exported reference LUTs still use a grid.
* Five four-layer 4K trials passed the example's 12 ms median limit. The warm medians were 5.38, 8.16, 5.60, 7.85 and 5.81 ms, with three warm-up frames and ten measured frames per trial. The largest individual sample was 14.65 ms.
* The packaged 440 Hz transport check measured 3 play segments with a maximum adjacent sample step of 0.005123 (limit 0.02). An earlier build reached 0.088 during a one-sample dropout. The transport worklet now interpolates isolated near-silent samples between matching neighbors during the restart window. Regression tests cover 44.1, 48 and 96 kHz, stereo isolation and continuous tone fidelity. Three local runs covered another nine segments with a maximum step of 0.005123.
* Save, Save As, Open, autosave isolation, conflicts, stalled download and probe shutdown, retry, dirty quit and export quit were tested in isolated profiles. The probe and real FFmpeg child both exited.
* Matching uses offline OKLab by default. Tests exercised the native PNG, JPEG, WebP, template and cube dialogs. The optional AI test checked two distinct 384 x 216 JPEGs, a Gemini-compatible request to a loopback server, strict JSON types and shape, all nine wheel components, bounded deltas and final values, one-step undo and fallback on malformed, disconnected and unconfigured requests. No live Gemini key or managed session was available. The managed route uses a single side-by-side image and was not tested live.
* The CLI retained two overlapping captions in SRT, VTT and OTIO. The OTIO fixture preserved 1.5x and reverse 0.75x rates, 70% opacity, a half-second source offset and a nine-frame dissolve. The [OTIO subset](https://opentimelineio.readthedocs.io/en/latest/tutorials/otio-serialized-schema-only-fields.html) uses LinearTimeWarp, opacity metadata and SMPTE_Dissolve. Media paths can still need manual relinking. Arbitrary third-party effects are outside this test.
* Type checking, 26 TypeScript tests, the MCP server test, 16 default Tauri tests, the locked GPU workspace suite and the opt-in MP4 readback, independent decoder and portable gray ramp checks passed.

## Compression

The native sources in this build are unchanged since [6bec5ab](https://github.com/brickbrick-holdings/brickbrick-mortar/commit/6bec5ab), the revision used for the five compositor trials and compression measurements. The compression script passed its speed, size, decode, faststart and fidelity checks. Synthetic samples use 45 frames at 1080p and 12 at 4K. The camera fixture uses 300 frames of sample-10s.mp4 at 1080p. Each size ratio divides bytes by the corresponding x264 veryfast CRF 22 reference.

| Source | Encoder | fps | Bytes | PSNR, dB | SSIM | Size ratio |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1080p | Portable | 117.03 | 60,186 | 52.275 | 0.996054 | 0.672 |
| 1080p | Windows | 29.83 | 67,026 | 53.129 | 0.996703 | 0.748 |
| 1080p | x264 | 86.41 | 89,592 | 54.642 | 0.997431 | 1.000 |
| 4K | Portable | 29.07 | 79,461 | 53.942 | 0.997685 | 0.709 |
| 4K | Windows | 10.78 | 55,516 | 53.878 | 0.996989 | 0.495 |
| 4K | x264 | 16.96 | 112,094 | 57.290 | 0.998666 | 1.000 |
| Camera | Mortar | 38.50 | 9,796,293 | 33.556 | 0.952165 | 1.486 |
| Camera | x264 | 97.31 | 6,594,303 | 38.914 | 0.983177 | 1.000 |

## Packages

All eight package jobs passed. The 24 GitHub assets matched the staged sizes and SHA-256 values. Both Ed25519 update manifests verified against the app's public key. The WebAssembly module passed validation.

| Windows portable | Bytes | SHA-256 |
| --- | ---: | --- |
| x64 | 35,249,152 | `9dcd0ae4d55089088a1a0d299e98d23996570a8bd17262a6503e143bfc7f7308` |
| ARM64 | 30,380,032 | `68147c93290319cbed61d71c832fc11c07812ecb1d6ecb304bf88343a9d64e75` |

Windows ARM64, macOS, Linux and WebAssembly have build coverage. FreeBSD and RISC-V Linux have library builds. Only Windows x64 received these desktop tests. Windows executables lack Authenticode signatures. Mac bundles are unsigned and unnotarized. The updater requires a higher version number. Install manually to move from an earlier 0.10.0 candidate.

## Reproduction

Set MORTAR_QA_EXE to the absolute path of the CI executable to test it with the desktop smoke scripts. The startup-close script also accepts this override. Keep FFmpeg and FFprobe on PATH and the pinned test tools under .tools. Use a fresh output directory for compression.

```sh
pnpm test
pnpm --filter @mortar/web exec tsc --noEmit
pnpm --filter @mortar/mcp-server test
cargo test --release --locked --manifest-path crates/Cargo.toml --features gpu
cargo test --release --locked --manifest-path src-tauri/Cargo.toml mp4_readback_matches_cpu -- --ignored --nocapture
cargo test --release --locked --manifest-path crates/Cargo.toml -p mortar-codecs -- --ignored --nocapture
# Run the following compositor example five times.
cargo run --release --locked --manifest-path crates/Cargo.toml -p mortar-render --features gpu --example layers
cargo build --release --locked --manifest-path crates/Cargo.toml -p mortar-codecs --example compare
python scripts/check-compression.py benchmark-010 --camera sample-10s.mp4
pnpm package:win
node tests/startup-close.mjs
node scripts/smoke-desktop.mjs --native --studio10 --dialogs
node scripts/smoke-desktop.mjs --native --studio10 --playback --cold-seeks
node scripts/smoke-desktop.mjs --native --studio9 --perf
node scripts/smoke-desktop.mjs --native --transport
node scripts/smoke-desktop.mjs --native --save
```
