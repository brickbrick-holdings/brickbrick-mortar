# Mortar 0.10.0 release candidate

[Source 6e90ab2](https://github.com/brickbrick-holdings/brickbrick-mortar/commit/6e90ab2759d5bd139073fe7b8dc622dc1157d664) passed all eight [package jobs](https://github.com/brickbrick-holdings/brickbrick-mortar/actions/runs/50465663348). [0.9.0](verification-09.md) remains the stable release. Use copies of projects when testing. This candidate reports version 0.10.0 internally. The Windows updater only offers higher stable versions, so switching to another 0.10.0 build requires a manual download.

## Published packages

All 24 [release assets](https://github.com/brickbrick-holdings/brickbrick-mortar/releases/tag/v0.10.0-rc.1) matched the staged SHA-256 digests and byte counts after publication. Both Ed25519 signatures verified against the embedded public key. The Windows x64 CI executable passed the studio, native dialog and dense timeline checks. The packaged CLI passed the three interchange checks. The stable updater still offers 0.9.0.

| Portable executable | SHA-256 |
| --- | --- |
| Windows x64, 34,822,144 bytes | `0034147caa17a62ed95884332ed82cd31d955283d8c430bb40a0e0ebba4f5ba3` |
| Windows ARM64 | `1e151796729a661cf532d4c13fc9d24e478df45670cdca38663a1f0b78ec2287` |

## Editor checks on Windows x64

The packaged app used a fresh data directory and a separate WebView2 profile for each run. The GPU reported Vulkan on an Intel Arc 140T. Test media was synthetic. FFmpeg and FFprobe generated fixtures and checked results outside the app. The native path did not install or invoke the legacy runtime for these tests.

| Test | Observed result |
| --- | --- |
| Percussion | A four-second fixture produced eight onsets. Kick, snare and hat ticks matched their requested colors. The ruler filtered correctly. Director cut at the measured kicks and inserted flash transitions at the snares. |
| Template | Four shots started at frames 0, 30, 60 and 90. Three cuts produced flash transitions. Saving and reopening a media-free template preserved the slots. A bin drag replaced one slot and retained its duration and transitions. A separate moving-shot test covers motion curves. |
| Match reference | The Rust fixture reduced mean OKLab error from 0.111163 to 0.003556. The desktop applied a clip frame and each of PNG, JPEG and WebP through the picker. One undo restored each preceding look. The exported cube contained 4,913 finite in-range RGB triples. |
| Numeric editing | One drag produced one undo. Redo, reset and numeric entry passed. |
| Program controls | Scale, rotation and crop changed saved values while native frames presented. A/B exposed its wipe. Space-drag moved the zoomed image without starting playback. |
| Workspace | Light and dark screenshots at 1280 x 720, 1440 x 900 and 1920 x 1080. No root, body or document overflow in either axis. Text, muted and selection tokens had at least 4.5 to 1 contrast on background, panel and well. This test covers these pairs and the captured layout only. |
| Timeline | The 500-clip test recorded 8.4 ms median and 8.7 ms maximum zoom intervals, zero position drift and zero playback React commits. A separate jump took 11.2 ms locally and 15.0 ms on the CI executable. Cache coverage rose from 2 to 21 green pixels after undo locally and from 2 to 26 with the CI executable. |
| Playback and editing | Three audio restart cycles recorded no detected discontinuities and a maximum adjacent sample change of 0.005123. Linked trims and drop positioning passed. Physical listening remains a separate check. |
| Native media | 120 decoded frames at widths 320 and 160 for half and quarter proxies. No interval exceeded eight frames between keyframes. Filmstrip, peak normalization, demo generation, native MP4, portable MP4 and WebM export passed. |
| File handling | Save, Save As, Open, autosave separation and conflict handling passed. Closing during a blocked download or probe took under 550 ms. Both probe and FFmpeg exited. Retry, dirty quit and export quit also passed. |
| Interchange | Two overlapping captions retained text, starts 33 and 57 and durations 33 and 42 at 30 fps after SRT, VTT and OTIO round trips through the CLI. |

The timeline measurements concern interaction latency. The short native playback smoke measured 3.88 presented frames per second on the local build and 5.62 on the CI executable at full preview quality. That is below real time. Proxy and reduced preview choices are available. No sustained playback rate is guaranteed.

## Reproduction

Run these from the repository root with the documented build dependencies. For an independently packaged Windows portable executable set `MORTAR_QA_EXE` to its absolute path for the smoke script. The dialog tests target the launched app process and write into the temporary QA folder.

```sh
pnpm test
pnpm --filter @mortar/web exec tsc --noEmit
pnpm --filter @mortar/mcp-server test
cargo test --release --locked --manifest-path crates/Cargo.toml --features gpu
cargo test --release --locked --manifest-path src-tauri/Cargo.toml mp4_readback_matches_cpu -- --ignored --nocapture
cargo test --release --locked --manifest-path crates/Cargo.toml -p mortar-codecs reconstructed_reference -- --ignored --nocapture
pnpm package:win
node tests/startup-close.mjs
node scripts/smoke-desktop.mjs --native --studio10 --dialogs
node scripts/smoke-desktop.mjs --native --studio9 --perf
node scripts/smoke-desktop.mjs --native --transport
node scripts/smoke-desktop.mjs --native --save
```

## Scope and remaining checks

* The automated suites passed, including 25 TypeScript tests, 15 default Tauri tests, the opt-in NV12 comparison and the independent reconstructed-frame decoder comparison. Pitch preservation was checked using a 440 Hz signal at 0.5x, 1.5x, 2x and reverse 1.5x. Musical quality on mixed sources still needs listening tests.
* Offline matching is the default. Optional Gemini refinement requires a configured credential or a managed session. Live refinement was not exercised. The mask, graph, keyframe, shortcut and fallback paths do not all have pixel-level regression tests. Wheel lightness controls and spline knots do not yet have individual animation diamonds. Legacy motion keys still load.
* Drum detection uses spectral heuristics and a four-beat phase estimate. Template speed, transitions and motion are inferred from the rendered example. Replacement uses a centered source segment or a speed fit. It cannot reconstruct an original editing project.
* Linear compositing uses float arithmetic and half-float intermediate surfaces between GPU batches. Output is quantized. Primary adjustments run in the shader. Spline and HSL controls build a sampled LUT on the CPU. Two-pass Gaussian blur is covered by renderer parity tests.
* The CLI supports a subset of the [OpenTimelineIO schema](https://opentimelineio.readthedocs.io/en/latest/tutorials/otio-serialized-schema-only-fields.html). It does not relink external media automatically or preserve arbitrary effects and retimes.
* The Mac backend uses [AudioToolbox conversion](https://developer.apple.com/documentation/audiotoolbox/audio-converter-services). Linux tries available VA, NVIDIA and x264 encoders before a portable fallback. CI built Windows x64 and ARM64, universal macOS, Linux x64 and ARM64 and WebAssembly. RISC-V Linux and FreeBSD are library builds only. No independent Mac, ARM or Linux device session or driver-by-driver validation was performed.
* Windows portable updater manifests use Ed25519. Windows binaries have no Authenticode publisher signature. Mac bundles are unsigned and unnotarized.
