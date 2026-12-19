# Mortar 0.9 development report

**Stable release blocked.** Version 0.8.0 is still the public download. The unpublished GitHub draft contains the previous [63a50e6](https://github.com/brickbrick-holdings/brickbrick-mortar/commit/63a50e65107c12827d0c82774fbe916e44fd9928) binaries. The [eight passing packaging jobs](https://github.com/brickbrick-holdings/brickbrick-mortar/actions/runs/50430633642) and 24 asset checksums apply to that draft only. The following development measurements use the revised source on Windows x64. No updater feed or release tag has been switched.

## Gate status

| Check | Result |
| --- | --- |
| Camera, 15 MB maximum and at most 1.5 times x264 | Pass. 9,796,293 bytes versus a 9,891,454 byte ceiling. Ratio 1.486. |
| Camera SSIM at least 0.95 | Pass. 0.952165. |
| Portable 1080p and 4K synthetic speed | Pass. 53.64 and 18.93 fps against 35 and 12 fps. |
| Windows system encoder, 1080p | Pass. 67,026 bytes and 53.13 dB against 200,000 bytes and 40 dB. |
| Four resident 4K layers with CPU readback, median at most 12 ms | Latest run passed at 11.62 ms. Inconsistent across runs. Earlier medians were 15.22, 9.92, 16.56, 31.58 and 21.65 ms. |
| Dense sequence, maximum 16.6 ms with zero drift | Blocked. Two consecutive runs peaked at 58.4 and 30.5 ms. Both pointer drift and playback commits were zero. |
| Native Save, Save As and Open | Pass. The dialog accepted the suggested name in Documents/Mortar Projects without a test path override. |

## Export measurements

Windows x64, Intel Arc 140T, release builds. MB uses decimal units. PSNR is in dB. FPS covers writing the file and excludes the subsequent quality analysis. The FFmpeg run reads raw files and includes process startup. The short synthetic runs are especially sensitive to startup and system load. Results are individual measurements, not sustained throughput guarantees.

| Input at 30 fps | Encoder | Bytes | MB | PSNR | SSIM | FPS |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1080p, 45 synthetic frames | Mortar Balanced | 60,186 | 0.060 | 52.28 | 0.996054 | 53.64 |
| 1080p, 45 synthetic frames | Windows Media Foundation | 67,026 | 0.067 | 53.13 | 0.996703 | 21.22 |
| 1080p, 45 synthetic frames | FFmpeg libx264 | 89,592 | 0.090 | 54.64 | 0.997431 | 44.88 |
| 2160p, 12 synthetic frames | Mortar Balanced | 79,461 | 0.079 | 53.94 | 0.997685 | 18.93 |
| 2160p, 12 synthetic frames | Windows Media Foundation | 55,516 | 0.056 | 53.88 | 0.997647 | 8.31 |
| 2160p, 12 synthetic frames | FFmpeg libx264 | 112,094 | 0.112 | 57.29 | 0.998666 | 10.79 |
| 1080p, 300 camera frames | Mortar Balanced | 9,796,293 | 9.796 | 33.56 | 0.952165 | 18.47 |
| 1080p, 300 camera frames | FFmpeg libx264 | 6,594,303 | 6.594 | 38.91 | 0.983177 | 62.52 |

The [Samplelib ten-second MP4](https://samplelib.com/sample-videos.html) was decoded to RGB24 at 30 fps. Both encoders read the same frames. The portable writer also emitted silent AAC for this sample. The camera reference was video only. Synthetic files include the same PCM source. FFmpeg used libx264 veryfast, CRF 22 and 4:2:0. The metric pass compared decoded frames with RGB converted to BT.709 YUV. The revised Windows path specifies limited range and requests High profile, quality mode, CABAC and a two-second GOP when supported. Individual driver options can be declined.

* The first camera run at 0.112 bits per pixel produced 11,019,753 bytes and 0.956461 SSIM. The passing run used 0.097 and the same raw RGB file. The table shows a fresh decode of the original camera file. Both passing runs had identical file sizes and scores. The first passing run reached 75.32 fps at 1080p and 28.87 fps at 4K on synthetic frames. The earlier draft measured 31,091,007 bytes and 0.963134 SSIM. The size reduction cost some fidelity. Both the sample choice and the small SSIM margin matter for other footage.
* The 35 and 12 fps gates are the synthetic portable writer checks in the script. Camera speed and Windows system encoder speed are reported separately. The synthetic files use 0.672 and 0.709 times the x264 file sizes.
* A separate reference test compares all reconstructed 4:2:0 samples with independent strict FFmpeg decoding over 16 patterned frames with motion and scene changes. It passed. The test is opt-in because it requires an external decoder.
* All eight files decoded without warnings or errors with FFmpeg in strict mode. Both Mortar MP4 paths put the index before the media. Separate packaged tests exported system MP4, portable MP4, WebM, then system MP4 again at each resolution. All eight decoded strictly.
* AAC measured 2.250 kbps for silence and 160.113 kbps for a deterministic broadband stereo noise fixture. Music transparency and transient pre-echo still need separate tests.

## Editing and playback

Edit, Audio, Color and Compact have saved splitter positions and dock controls. Use Ctrl+K for commands. The Audio workspace has channel strips and a master strip with pan, gain, stereo meters, momentary loudness, an 80 Hz low cut and fixed compression. The native normalization pass measures integrated loudness and true peak. Its generated tone test passed the -16 LUFS target within 0.5 LU. Per-channel meters are estimates from the live Web Audio graph.

Use the Color workspace for waveform, RGB parade, histogram or vectorscope. The video inspector offers 12 blend settings, rectangle or ellipse masks, feather, inversion and animated crop and position. Double-click a compound clip to edit its timeline. Use Parent timeline to return, or Expand compound clip to restore the individual clips.

| Windows test | Observation |
| --- | --- |
| Fresh isolated desktop profile | Tested with independent disposable libraries for transport, save and dense timeline checks. |
| File commands | Ctrl+S, Ctrl+Shift+S, Ctrl+O, Ctrl+K entries, dirty indicator, autosave isolation, in-place save, reload, conflict detection and button click passed. |
| Light and dark at 1280 by 720, 1440 by 900, 1920 by 1080 | Six screenshots. No root overflow or page scrolling. |
| Fader, GPU scopes, mask keys and nested edits | One undo per fader gesture, all scopes produced signal, key and nested changes survived project save. |
| Paused meter and monitor | Zero animation callbacks in a settled 500 ms sample. |
| 500 clips, 10 tracks | Zero React root commits over 1.2 s of playback. 500 visible clip elements at fit, 60 after zoom. |
| 20 zoom events | Medians were 8.9 and 8.7 ms. The second measured frame took 58.4 ms in one run and 30.5 ms in the next. Two additional frames took 17.0 and 16.7 ms in the second run. Wheel handlers took at most 2.4 ms. Anchor drift was zero and playhead error stayed below 0.001 px. The maximum remains the acceptance metric. |
| Four GPU layers | Four separately uploaded resident RGBA surfaces, black base, one compute pass, one full CPU readback. Three warmup frames followed by ten timed samples per run. The latest median at 1080p was 5.93 ms. At 4K the latest median was 11.62 ms and the slowest frame took 17.19 ms. NV12 black and white updates passed at both sizes. An instrumented 4K run under load measured 18.45 ms overall. In its ten warm samples GPU work plus staging took 8.07 to 22.63 ms and copying the mapped image into reusable CPU storage took 3.24 to 10.71 ms. The test includes both stages. |
| GPU reference tests | Within two channel steps across the tested combinations of 12 blends, masks, crop, RGB, BT.601 and BT.709 on Vulkan. |
| Ruler and header | Dragging on the ruler and drop hint left no selected text. After scrolling, the playhead stayed at the edge when scrubbing into the track controls. No timeline content received pointer hits through the gutter. |
| Empty timeline | Normal wheel input passed the source end while the page stayed still. The edit remained 120 frames until a media drag placed both linked components at frame 751. The clip remained under the pointer after the timeline grew. |
| Source bounds | Outward drag stopped at 120 frames, inward drag reached 80, then outward stopped at 120. Audio and picture stayed linked. One run missed the inward drag. The next two full runs passed, and no run exceeded the original length. |
| Pause and resume | Three native playback cycles scheduled an 8 ms ramp to 0.0001 before media pause and an 8 ms gain attack on resume. The master bus measurement below checks the signal before it reaches the physical output. |
| Startup and quit | Blocked download, stalled probe, retry, dirty quit and export quit passed. The stalled probe and FFmpeg processes exited. |

### Transport audio

A 440 Hz sine fixture exposed a discontinuity even with the gain events in the right order. The largest jump between adjacent samples was 0.15714 on a normalized scale. Pause now follows the audio clock. A stereo worklet adds 8 ms of preview lookahead and smooths sudden discontinuities near transport changes. The export bus does not use this worklet. Webviews without worklet support retain the gain ramps.

Before the last waveform display change, three runs of three starts and pauses each measured maximum jumps of 0.00512, 0.00512 and 0.00511, below the fixture limit of 0.02. The final packaged rerun measured 0.00512 across three more starts and pauses with no jumps above the threshold. The fixture peaks were approximately 0.089. The test checks for three distinct signals and verifies that the worklet was connected. Separate tests preserve continuous stereo tone samples at 44.1, 48 and 96 kHz after the delay, and cover simulated dropouts and phase changes. There was no physical speaker or headphone listening test.

### Timeline behavior

Zoom state is local to the timeline. The waveform image cache holds up to 16 rasters per asset. All 30 audio clips remaining after the test zoom shared the same 512-pixel source. Overview clips narrower than 36 px show detailed gain and fade controls on selection. The trim edges remain accessible without selection.

The timeline reserves four extra spans to the right of the edit. Use the wheel over the ruler or lanes to move through time. Use it over the track names to scroll vertically. Empty space alone does not extend an export. A clip placed after a gap becomes part of the edit and extends the export through that gap.

The 500-clip test measures time to the next animation frame after each wheel event. An intermediate build reached a 15.3 ms maximum once, then failed at 50.3 ms. A trace across the initial jump from 500 to 60 clips showed a 53.5 ms main frame including React work, layout, painting and compositing. A diagnostic software waveform experiment showed long Windows presentation waits as well. That experiment was discarded. No slow frames are trimmed from the gate.

The full desktop regression suite also exercised project migration, backup, file import, fonts, 17 transitions, review and undo, selected-range export and portable project round trips. Some legacy tests use the optional FFmpeg path. The native tests use FFmpeg externally to create and check fixtures.

## Windows verification scope

The TypeScript suite passed 23 tests including two audio continuity checks. The Rust workspace passed 21 tests without GPU support and 22 with it, including GPU parity and authenticated loopback requests. The independent decoder check passed separately. The Tauri suite passed 12 tests. The Node MCP stdio test passed. The packaging checks below apply to Windows x64 only.

Both packages are local development builds. The portable executable was launched with fresh, isolated profiles. Its SHA-256 matched the generated checksum file. The generated NSIS install script includes the Documents folder hook. The installer was built and inspected but was not installed on the test machine.

| Windows artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| Mortar-0.9.0-windows-x64.exe | 34,234,368 | <code>a32b202c435ce2114f695aca6a1fe91d419d31f30e4fe170b33ebaf8694fc487</code> |
| Mortar_0.9.0_x64-setup.exe | 9,349,408 | <code>4f369ac4f95e462d08d7081a2957e94ce37619e48c110e037811801d83a86446</code> |

## Director and integrations

* Local compound requests stage changes in memory. Tests covered pacing, zoom and music ducking together. Shot assembly uses motion and beat data. A chorus without a matching marker uses a high-energy region. Ducking estimates activity from other audio clips and requires a separate music clip. It cannot identify the speaker.
* The shot index is cached by source digest. Current frame context includes nearby clips and available shot tags. The five-turn test measured compact serialized changes on 40 clips. Provider token counts remain unverified. A local check renders up to four changed frames and flags near-black results.
* The CLI serves stdio and an opt-in loopback HTTP endpoint. An in-process Rust test checked missing and invalid bearer headers, foreign origin rejection, initialization, notification and tool discovery. CLI stdio tests checked compact changes, history and discovery of five macros. See [MCP usage](../packages/mcp-server/README.md).
* Director and MCP share pacing, beat montage, J/L cuts, transcript cutaways and mix leveling. Tests cover audio-only offsets and source handles, beat placement, utterance timing and measured ducked PCM. Transcription stores source-timed words and utterances in a local asset sidecar. The level command uses the same stereo mix bus as export. It targets -16 LUFS subject to master range and true peak limits.
* Gemini BYOK and Anthropic use native tool definitions. OpenAI-compatible clients receive one instruction guide and a typed function schema. Managed Gemini gets its schema through the gateway prompt. Automated checks cover schema construction and multiple inspect operations including queries after the first array element. The local compatibility fixture passed. No live paid provider calls were made for this revision.

## Remaining engineering and validation

* The first-party H.264 path uses reconstructed I16 and P16 prediction, iterative hexagon search, six-tap half-pel luma and interpolated chroma, post-quantization skip and in-loop deblocking, adaptive keyframes, CAVLC and quantizer feedback. The four presets target quantizers 30, 22, 19 and 16. These values use Mortar’s own rate controller. CAVLC met the camera size and quality gates, so the conditional software CABAC implementation was deferred. Quarter-pel luma, additional partitions and a full AAC psychoacoustic model remain open.
* GPU batches reuse surfaces and read back once per batch. Adjustments and nested passes can require additional batches. Float16 composition, zero-copy hardware export, full Gaussian parity, all native proxy paths, pitch-preserving native retiming and independent Mac, Linux and ARM device checks remain open. The nested editor preserves the parent span and uses expanded audio. Shared linked sequence definitions, arbitrary floating panels, and universal preview and export parity are incomplete.
* Further work includes a fully incremental speaker and transcript graph, live provider verification, automated visual and mix repairs, an authenticated desktop bridge, frame and export resources, and MCP Inspector validation. The current checkpoint uses local signals and bounded corrections. It does not certify edits as ready to publish.
* Windows file metadata identifies BrickBrick LLC. The executables lack a trusted Authenticode signature. Both previous draft Ed25519 updater manifests verified locally. The Mac app is unsigned and unnotarized. A live upgrade from 0.8.0 is pending stable promotion. All 24 previous draft files matched their GitHub byte counts and SHA-256 digests.

## Reproduction

Build the CLI and Windows executable first. Commands assume a release build and a local FFmpeg executable for fixture checks. Use a new directory for raw benchmark files. The comparison needs several GB of temporary storage. The performance test and compression checker intentionally fail when their limits are missed.

    pnpm package:win
    pnpm test
    pnpm test:e2e
    cargo test --release --locked --manifest-path crates/Cargo.toml --features gpu
    cargo build --release --locked --manifest-path crates/Cargo.toml -p mortar-cli
    pnpm --filter @mortar/mcp-server test
    node scripts/smoke-desktop.mjs --native --save
    node scripts/smoke-desktop.mjs --native --transport
    node scripts/smoke-desktop.mjs --native --studio9
    node scripts/smoke-desktop.mjs --native --studio9 --perf
    node scripts/smoke-desktop.mjs --native --shots
    node scripts/smoke-desktop.mjs --native --uhd
    node tests/startup-close.mjs
    cargo run --release --manifest-path crates/Cargo.toml -p mortar-render --features gpu --example layers
    cargo build --release --manifest-path crates/Cargo.toml -p mortar-codecs --example compare
    cargo test --release --locked --manifest-path crates/Cargo.toml -p mortar-codecs reconstructed_reference -- --ignored
    python scripts/check-compression.py benchmark-09-r2 --camera sample-10s.mp4
