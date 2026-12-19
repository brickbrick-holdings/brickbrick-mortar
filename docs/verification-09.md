# Mortar 0.9 development report

**Candidate only.** The desktop binaries come from [63a50e6](https://github.com/brickbrick-holdings/brickbrick-mortar/commit/63a50e65107c12827d0c82774fbe916e44fd9928). The [packaging workflow](https://github.com/brickbrick-holdings/brickbrick-mortar/actions/runs/50430633642) passed all eight jobs. Version 0.8.0 remains the stable download. The camera size, 4K speed, compositor and dense timeline measurements below block stable distribution.

## Export measurements

Windows x64, Intel Arc 140T, release builds. MB uses decimal units. PSNR is in dB. FPS covers writing the file and excludes the subsequent quality analysis. The FFmpeg run reads raw files and includes process startup. The short synthetic runs are especially sensitive to startup and system load. Results are individual measurements, not sustained throughput guarantees.

| Input at 30 fps | Encoder | Bytes | MB | PSNR | SSIM | FPS |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1080p, 45 synthetic frames | Mortar Balanced | 128,022 | 0.128 | 51.62 | 0.995285 | 42.33 |
| 1080p, 45 synthetic frames | Windows Media Foundation | 184,475 | 0.184 | 29.78 | 0.991737 | 23.55 |
| 1080p, 45 synthetic frames | FFmpeg libx264 | 89,592 | 0.090 | 54.64 | 0.997431 | 60.36 |
| 2160p, 12 synthetic frames | Mortar Balanced | 143,632 | 0.144 | 53.78 | 0.997600 | 11.49 |
| 2160p, 12 synthetic frames | Windows Media Foundation | 166,030 | 0.166 | 29.68 | 0.993147 | 8.27 |
| 2160p, 12 synthetic frames | FFmpeg libx264 | 112,094 | 0.112 | 57.29 | 0.998666 | 13.79 |
| 1080p, 300 camera frames | Mortar Balanced | 31,091,007 | 31.091 | 35.64 | 0.963134 | 27.02 |
| 1080p, 300 camera frames | FFmpeg libx264 | 6,594,303 | 6.594 | 38.91 | 0.983177 | 91.46 |

The [Samplelib ten-second MP4](https://samplelib.com/sample-videos.html) was decoded to RGB24 at 30 fps. Both encoders read the same frames. The portable writer also emitted silent AAC for this sample. The camera reference was video only. Synthetic files include the same PCM source. FFmpeg used libx264 veryfast, CRF 22 and 4:2:0. The metric pass compared decoded frames with RGB converted to BT.709 YUV. The system encoder used a different color conversion and its PSNR needs investigation.

* Portable synthetic size and quality passed. Files were 1.43 and 1.28 times the corresponding x264 outputs. The prior portable files were 9,705,561 and 14,292,483 bytes.
* 1080p exceeded 35 fps. 4K fell short of 12 fps. The 10-second camera file passed 0.95 SSIM but exceeded both the 15 MB limit and 1.5 times the x264 file. The measured ratio was 4.715.
* All eight files decoded without warnings or errors with FFmpeg in strict mode. Both Mortar MP4 paths put the index before the media. Separate packaged tests exported system MP4, portable MP4, WebM, then system MP4 again at each resolution. All eight decoded strictly.
* AAC measured 2.250 kbps for silence and 160.113 kbps for a deterministic broadband stereo noise fixture. Music transparency and transient pre-echo still need separate tests.

## Editing and playback

Edit, Audio, Color and Compact have saved splitter positions and dock controls. Use Ctrl+K for commands. The Audio workspace has channel strips and a master strip with pan, gain, stereo meters, momentary loudness, an 80 Hz low cut and fixed compression. The native normalization pass measures integrated loudness and true peak. Its generated tone test passed the -16 LUFS target within 0.5 LU. Per-channel meters are estimates from the live Web Audio graph.

Use the Color workspace for waveform, RGB parade, histogram or vectorscope. The video inspector offers 12 blend settings, rectangle or ellipse masks, feather, inversion and animated crop and position. Double-click a compound clip to edit its timeline. Use Parent timeline to return, or Expand compound clip to restore the individual clips.

| Windows test | Observation |
| --- | --- |
| Fresh isolated desktop profile | Shell ready in 1,212 ms. 20.34 presented fps on the 640 by 360 playback fixture. |
| Light and dark at 1280 by 720, 1440 by 900, 1920 by 1080 | Six screenshots. No root overflow or page scrolling. |
| Fader, GPU scopes, mask keys and nested edits | One undo per fader gesture, all scopes produced signal, key and nested changes survived project save. |
| Paused meter and monitor | Zero animation callbacks in a settled 500 ms sample. |
| 500 clips, 10 tracks | Zero React root commits over 1.2 s of playback. 500 visible clip elements at fit, 60 after zoom. |
| 20 zoom events | 125.30 ms median, 213.40 ms maximum, 0.397 px maximum anchor drift. The gate is 16.6 ms and zero drift. |
| Four GPU layers including upload and readback | Median 16.40 ms at 1080p and 65.04 ms at 4K over ten warm frames. The 4K gate is 12 ms. |
| GPU reference tests | Within two channel steps across the tested combinations of 12 blends, masks, crop, RGB, BT.601 and BT.709 on Vulkan. |
| Source bounds | Outward drag stopped at 120 frames, inward drag reached 80, then outward stopped at 120. Audio and picture stayed linked. |
| Pause and resume | Three native gain ramps returned to zero and restarted. This does not measure audible pops at the physical output. |
| Startup and quit | Blocked download, stalled probe, retry, dirty quit and export quit passed. The stalled probe and FFmpeg processes exited. |

The full desktop regression suite also exercised project migration, backup, file import, fonts, 17 transitions, review and undo, selected-range export and portable project round trips. Some legacy tests use the optional FFmpeg path. The native tests use FFmpeg externally to create and check fixtures.

## Director and integrations

* Local compound requests stage changes in memory. Tests covered pacing, zoom and music ducking together. Shot assembly uses motion and beat data. A chorus without a matching marker uses a high-energy region. Ducking estimates activity from other audio clips and requires a separate music clip. It cannot identify the speaker.
* The shot index is cached by source digest. Current frame context includes nearby clips and available shot tags. The five-turn test measured compact serialized changes on 40 clips. Provider token counts remain unverified. A local check renders up to four changed frames and flags near-black results.
* The CLI supports stdio MCP in memory, including loading a .mortar snapshot, reading the outline and recent changes, critique, compound edits and undo. The protocol test checked compact responses and history. See [MCP usage](../packages/mcp-server/README.md).

## Remaining engineering and validation

* The first-party H.264 path uses reconstructed I16 and P16 prediction, full-pixel motion search with chroma interpolation, adaptive keyframes, CAVLC and quantizer feedback. The four presets target quantizers 30, 22, 19 and 16. These values use Mortar’s own rate controller. CABAC, loop deblocking, fractional luma motion, additional partitions and a full AAC psychoacoustic model remain open.
* GPU batches reuse surfaces and read back once per batch. Adjustments and nested passes can require additional batches. Float16 composition, zero-copy hardware export, full Gaussian parity, all native proxy paths, pitch-preserving native retiming and independent Mac, Linux and ARM device checks remain open. The nested editor preserves the parent span and uses expanded audio. Shared linked sequence definitions, arbitrary floating panels, and universal preview and export parity are incomplete.
* Further work includes a fully incremental speaker and transcript graph, provider schema parity, all five editorial macros, automated visual and mix repairs, an authenticated desktop bridge, HTTP MCP, frame and export resources, and MCP Inspector validation. The current checkpoint uses local signals and bounded corrections. It does not certify edits as ready to publish.
* Windows file metadata identifies BrickBrick LLC. The executables lack a trusted Authenticode signature. Both Ed25519 updater manifests verified locally. The Mac app is unsigned and unnotarized. A live upgrade from 0.8.0 is pending stable promotion. All 24 draft files matched their GitHub byte counts and SHA-256 digests.

## Reproduction

Build the CLI and Windows executable first. Commands assume a release build and a local FFmpeg executable for fixture checks. Use a new directory for raw benchmark files. The comparison needs several GB of temporary storage. The performance test and compression checker intentionally fail when their limits are missed.

    pnpm package:win
    pnpm test
    pnpm test:e2e
    cargo test --release --locked --manifest-path crates/Cargo.toml --features gpu
    cargo build --release --locked --manifest-path crates/Cargo.toml -p mortar-cli
    pnpm --filter @mortar/mcp-server test
    node scripts/smoke-desktop.mjs --native --studio9
    node scripts/smoke-desktop.mjs --native --studio9 --perf
    node scripts/smoke-desktop.mjs --native --shots
    node scripts/smoke-desktop.mjs --native --uhd
    node tests/startup-close.mjs
    cargo run --release --manifest-path crates/Cargo.toml -p mortar-render --features gpu --example layers
    cargo build --release --manifest-path crates/Cargo.toml -p mortar-codecs --example compare
    python scripts/check-compression.py benchmark-09 --camera sample-10s.mp4
