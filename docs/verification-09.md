# Mortar 0.9 release report

**Stable release [f56e128](https://github.com/brickbrick-holdings/brickbrick-mortar/commit/f56e1284a7ecca02987ee54f3267edfffd23ce0f).** The Windows measurements below use local release builds on an Intel Arc 140T. The public packages are built independently by [eight CI jobs](https://github.com/brickbrick-holdings/brickbrick-mortar/actions/runs/50458634714). All eight passed. The package inventory contains 24 files including the SHA-256 list and both Ed25519 updater manifests.

## Gate status

| Check | Result |
| --- | --- |
| Camera, 15 MB maximum and at most 1.5 times x264 | Pass. 9,796,293 bytes versus a 9,891,454 byte ceiling. Ratio 1.486. |
| Camera SSIM at least 0.95 | Pass. 0.952165. |
| Portable 1080p and 4K synthetic speed | Pass. 80.22 and 28.36 fps against 35 and 12 fps. |
| Windows system encoder, 1080p | Pass. 67,026 bytes and 53.13 dB against 200,000 bytes and 40 dB. |
| Four resident 4K layers with mapped CPU readback, median at most 12 ms | Pass on Intel Arc 140T. Five consecutive medians of 7.10, 8.85, 9.00, 10.95 and 11.10 ms. |
| Toggle media bin | Pass. The old executable retained the media library. The new one hides and restores it without starting a file command. |
| Dense sequence, maximum 16.6 ms with zero drift | Pass. Three consecutive maxima of 8.8, 9.7 and 9.2 ms with zero drift and zero React commits during playback. |
| Native Save, Save As and Open | Pass. The dialog accepted the suggested name in Documents/Mortar Projects without a test path override. |

## Export measurements

Windows x64, Intel Arc 140T, release builds. MB uses decimal units. PSNR is in dB. FPS covers writing the file and excludes the subsequent quality analysis. The FFmpeg run reads raw files and includes process startup. The short synthetic runs are especially sensitive to startup and system load. Results are individual measurements, not sustained throughput guarantees.

| Input at 30 fps | Encoder | Bytes | MB | PSNR | SSIM | FPS |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1080p, 45 synthetic frames | Mortar Balanced | 60,186 | 0.060 | 52.28 | 0.996054 | 80.22 |
| 1080p, 45 synthetic frames | Windows Media Foundation | 67,026 | 0.067 | 53.13 | 0.996703 | 26.08 |
| 1080p, 45 synthetic frames | FFmpeg libx264 | 89,592 | 0.090 | 54.64 | 0.997431 | 79.99 |
| 2160p, 12 synthetic frames | Mortar Balanced | 79,461 | 0.079 | 53.94 | 0.997685 | 28.36 |
| 2160p, 12 synthetic frames | Windows Media Foundation | 55,516 | 0.056 | 53.88 | 0.997647 | 9.82 |
| 2160p, 12 synthetic frames | FFmpeg libx264 | 112,094 | 0.112 | 57.29 | 0.998666 | 18.49 |
| 1080p, 300 camera frames | Mortar Balanced | 9,796,293 | 9.796 | 33.56 | 0.952165 | 24.93 |
| 1080p, 300 camera frames | FFmpeg libx264 | 6,594,303 | 6.594 | 38.91 | 0.983177 | 71.78 |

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
| 20 zoom events per run | Three consecutive medians of 8.5 ms. Maxima were 8.8, 9.7 and 9.2 ms. The initial jumps took 9.4, 9.5 and 13.6 ms. The maximum handler time during the measured sequences was 3.4 ms. The largest playhead error was below 0.001 px. The five audio canvases showed peak and RMS data. Tiles stayed within the viewport plus 528 CSS pixels. All temporary transforms cleared on settle. |
| Four GPU layers | Three warmups then ten timed frames per process. The table below shows five consecutive processes. Each frame used four separately uploaded RGBA surfaces, an opaque black base, one compute pass and a full staging readback. |
| GPU reference tests | Within two channel steps across the tested combinations of 12 blends, masks, crop, RGB, BT.601 and BT.709 on Vulkan. |
| Ruler and header | Dragging on the ruler and drop hint left no selected text. After scrolling, the playhead stayed at the edge when scrubbing into the track controls. No timeline content received pointer hits through the gutter. |
| Empty timeline | Normal wheel input passed the source end while the page stayed still. The edit remained 120 frames until a media drag placed both linked components at frame 751. The clip remained under the pointer after the timeline grew. |
| Source bounds | Outward drag stopped at 120 frames, inward drag reached 80, then outward stopped at 120. Audio and picture stayed linked. All three final transport runs passed. |
| Pause and resume | Three native playback cycles scheduled an 8 ms ramp to 0.0001 before media pause and an 8 ms gain attack on resume. The master bus measurement below checks the signal before it reaches the physical output. |
| Startup and quit | Blocked download, stalled probe, retry, dirty quit and export quit passed. The stalled probe and FFmpeg processes exited. |

### Transport audio

A 440 Hz sine fixture exposed a discontinuity even with the gain events in the right order. The largest jump between adjacent samples was 0.15714 on a normalized scale. Pause now follows the audio clock. A stereo worklet adds 8 ms of preview lookahead and smooths sudden discontinuities near transport changes. The export bus does not use this worklet. Webviews without worklet support retain the gain ramps.

During a run concurrent with installer packaging the test recorded four signal segments and a maximum jump of 0.09575. The master tap observed discontinuities at the start of audio buffers. Native save and legacy file dialog tests also timed out during the first regression sweep. These observations do not establish the cause. The isolated save and legacy reruns passed. Three consecutive transport runs then measured 0.00511, 0.00512 and 0.00511, each over three distinct starts and pauses, below the 0.02 threshold. The tap confirmed the active worklet. Physical listening and playback under heavy system load remain separate validation tasks.

### Timeline behavior

Zoom state is local to the timeline. Each track has a raster bounded by the viewport plus 528 CSS pixels of overscan. A zoom inside that range reuses the tile. A jump outside it replaces the visible range before accepting another zoom input. Small clips expose trim edges, then reveal detailed gain and fade controls on selection or after a zoom settles. Each track has at most one canvas for thumbnails or waveforms. A weakly keyed cache holds up to 16 in-memory waveform rasters per asset. During a large zoom the renderer can transform the previous canvas while its content covers the new tile. A subsequent draw at the new resolution restores detail. Cache line updates are deferred during continuous zoom.

The timeline reserves four extra spans to the right of the edit. Use the wheel over the ruler or lanes to move through time. Use it over the track names to scroll vertically. Empty space alone does not extend an export. A clip placed after a gap becomes part of the edit and extends the export through that gap.

The 500-clip test measures time from each wheel event to the next animation frame. It reports the initial jump separately and gates the maximum across the next 20 events. No frame is trimmed from that series. The first percentage-layout attempt produced 38.3, 20.7 and 19.2 ms maxima. Bounded track rasters improved median response to about 8.6 ms. A diagnostic trace still showed 31 ms of GPU raster work following the large jump. Those traces are separate from the timed gate.

### GPU readback

| Run | 1080p median (ms) | 4K median (ms) | 4K maximum (ms) |
| --- | ---: | ---: | ---: |
| 1 | 2.19 | 7.10 | 14.12 |
| 2 | 2.48 | 8.85 | 13.85 |
| 3 | 2.52 | 9.00 | 17.43 |
| 4 | 2.74 | 10.95 | 12.87 |
| 5 | 3.79 | 11.10 | 15.34 |

The four-layer benchmark now consumes the full mapped RGBA buffer in a callback and checks pixels at the beginning, middle and end. It includes GPU submission, staging copy, synchronization, mapping and unmapping. The previous benchmark also copied 33,177,600 bytes to an owned vector. Callers of `layers_into` still pay for that extra copy. The median gate does not constrain individual frames. The normal and general kernels now handle four pixels per invocation in groups of 256 threads. The normal kernel already handled four pixels in smaller groups.

For MP4, a final GPU pass reuses the idle surface for limited-range NV12. The 4K readback transfers 12,441,600 bytes. CPU composition, empty frames and sizes incompatible with 4 by 2 packing use the CPU conversion. Intermediate adjustment and nested frames remain RGBA. An opt-in test compared every output byte with the CPU implementation for BT.601 and BT.709, including a five-layer stack. Both matrices passed. NV12 input updates also passed black and white checks at both benchmark sizes.

The full desktop regression suite also exercised project migration, backup, file import, fonts, 17 transitions, review and undo, selected-range export and portable project round trips. Some legacy tests use the optional FFmpeg path. The native tests use FFmpeg externally to create and check fixtures.

## Windows verification scope

The TypeScript suite passed 23 tests including two audio continuity checks. The Rust workspace passed 21 tests without GPU support and 22 with it, including GPU parity and authenticated loopback requests. The independent decoder and grayscale ramp checks passed separately. Linux CI exposed excessive quantization during fades in small frames. The portable controller now reserves a minimum of 4,096 bits per frame for its feedback calculation. The 1080p and 4K budgets are unchanged. The Tauri suite passed 12 tests. The Node MCP stdio test passed. The packaging checks below apply to Windows x64 only.

Both packages are local development builds. The portable executable was launched with fresh, isolated profiles. Its SHA-256 matched the generated checksum file. The generated NSIS install script includes the Documents folder hook. The installer was built and inspected but was not installed on the test machine.

| Windows artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| Mortar-0.9.0-windows-x64.exe | 34,258,944 | <code>1d6ef8d243e39170d01d02d360287ae3bacde4394fdcbd98a75e3f60e95cb775</code> |
| Mortar_0.9.0_x64-setup.exe | 9,362,725 | <code>9e0aa9a86d8c27c26298041e599ec40f930e1de199b2718792ed4b517566b659</code> |

## Cross-platform build scope

Desktop jobs built Windows x64 and ARM64, universal macOS and Linux x64 and ARM64 packages. A separate job built WebAssembly. RISC-V Linux and FreeBSD compiled the portable engine and context libraries without native desktop dependencies. The library-only mixer reads 48 kHz stereo float WAV files. The desktop packages keep platform decoding enabled. The portable-only unit suite passed eight tests including frame-range PCM reads.

The CI portable Windows x64 SHA-256 is <code>0bbb4cc9cdd5cd126028495fa63eb1163ead26455ac56b12264645074f1b6678</code>. For Windows ARM64 it is <code>4ff48b472b66c55879bbb03b219afefd40899ecc08230308c13cdce4ddcda516</code>. Both updater signatures verified against the embedded public key. The checksum file covers the other 23 files. All 24 [published assets](https://github.com/brickbrick-holdings/brickbrick-mortar/releases/tag/v0.9.0) matched the CI files in both byte count and SHA-256.

The Windows x64 updater test launched an isolated 0.8.0 copy, added a visual track, changed the theme, then used Update & Restart against the public channel. The replacement matched the x64 digest above, reopened the same project ID with the extra track and theme, reported no further update and removed its staging files. The fresh 0.8.0 profile starts with Untitled sequence. The test now expects this instead of the old bundled example.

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
* Windows file metadata identifies BrickBrick LLC. The executables lack a trusted Authenticode signature. The Windows update manifests use Ed25519. The Mac app is unsigned and unnotarized. Signing the updater does not supply Windows publisher trust.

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
    cargo test --release --locked --manifest-path src-tauri/Cargo.toml mp4_readback_matches_cpu -- --ignored
    cargo test --release --locked --manifest-path crates/Cargo.toml -p mortar-codecs --test native portable_grey_ramp -- --ignored
    cargo test --release --locked --manifest-path crates/Cargo.toml -p mortar-codecs -p mortar-context -p mortar-engine --lib --no-default-features
    cargo run --release --locked --manifest-path crates/Cargo.toml -p mortar-render --features gpu --example layers
    cargo build --release --manifest-path crates/Cargo.toml -p mortar-codecs --example compare
    cargo test --release --locked --manifest-path crates/Cargo.toml -p mortar-codecs reconstructed_reference -- --ignored
    python scripts/check-compression.py benchmark-09-frame1 --camera sample-10s.mp4
