# BrickBrick Mortar

Mortar is a local-first video editor for Windows, macOS and Linux. It opens a native desktop window with a layered timeline, a program monitor and an assistant that proposes edits for review.

The [stable 0.9.0 report](docs/verification-09.md) covers release checks, performance and Windows update verification. Try the [0.10.0 release candidate](https://github.com/brickbrick-holdings/brickbrick-mortar/releases/tag/v0.10.0-rc.1) on a copy of your project. See the [0.10 verification report](docs/verification-010.md) for measured performance and limitations. The editing instructions below describe that branch.

## Run Mortar

Download [Mortar 0.9.0 for Windows x64](https://github.com/brickbrick-holdings/brickbrick-mortar/releases/download/v0.9.0/Mortar-0.9.0-windows-x64.exe) and double-click the portable executable. The portable executable has no Windows Authenticode signature. Mortar authenticates future updates with a signed release manifest. Compare its SHA-256 digest with the [release checksum](https://github.com/brickbrick-holdings/brickbrick-mortar/releases/download/v0.9.0/SHA256SUMS.txt).

On Windows, Mortar uses the Microsoft Edge WebView2 Evergreen Runtime. On systems missing it, install the [Microsoft runtime](https://developer.microsoft.com/microsoft-edge/webview2/). A fresh profile opens a blank sequence. Media tools run locally. Select **Settings > Use legacy FFmpeg** and save to opt into the compatibility backend. On Windows that option can download a verified archive. Existing profiles retain their projects.

Find [desktop downloads and checksums](https://github.com/brickbrick-holdings/brickbrick-mortar/releases/tag/v0.9.0) for Windows x64 and ARM64, universal Mac and Linux x64 and ARM64. Mac builds are unsigned and not notarized. Mac uses AVFoundation. Linux uses WebKitGTK 4.1 and the installed GStreamer plugins. Playback support varies by system. Mac and Linux speech requires whisper-cli. The standalone Flatpak uses the GNOME 49 runtime.

## Editing on main

- In **Assistant > Director**, choose **Create Template from Example Video**. Drop footage onto a numbered slot to fit a new shot to that interval. Save the detected plan as a .mortar-template to use the rhythm in a different project. Motion, speed and transitions are estimates.
- On an audio clip choose **Detect Beats**, then filter the timeline by percussion. Try "cut on kicks" or "flash on snares" and review the changes.
- In **Clip > Color**, select a reference image or a clip frame. Matching runs locally. The optional **AI Refine Grade** mode sends the paired images to the configured vision service. Drag the A/B wipe to check the grade.
- In **Program**, choose Transform, Crop or Mask to edit on the image. Drag a numeric row to scrub, hold Shift for finer control, click to enter a value or double-click to reset.

Open **Assistant > Director**. Select video shots and add music with audible transients. Without a visual selection the recipe uses the first unlocked picture track. Select an audio clip to choose the rhythm source. Review the proposed cut times before applying. Split visuals detach from linked sound so the song keeps its timing.

- **TikTok** and **Anime / AMV** alternate available shots, add motion keys and place flashes and whip transitions. Adjust impact and the number of beats per cut. Half beats use the midpoint between adjacent attacks.
- **Talking head** and **Cinematic** leave more space between edits. **Sync to beat** makes straight splits. Existing shot boundaries remain. Remove transitions before recutting.
- **Speed ramp** keeps the selected shot intact. Select a forward 1x video with at least 24 frames and no fades or transitions. Expand **Clip > Speed > Value & velocity graph** to change its timing. The rate envelope is normalized to the original source duration.
- Double-click a bin item to open **Source**. Choose the target tracks. Use I and O to mark an inclusive source range. Comma inserts it and period overwrites. Semicolon lifts the same duration at the playhead. Apostrophe extracts it and closes the gap. Escape returns to Program.
- Use **Clip > Video** to animate position, rotation, scale or opacity. Choose Continuous Bezier to drag handles. In **Color**, drag each wheel, adjust lightness or double-click to reset. Save the combined grade as a 17-point cube.
- The thin ruler strip turns green for resident frames. Yellow shows uncached frames and red identifies likely expensive effects. Edits reuse matching frames while they remain in the 128 MiB memory cache.
- **Check my edit** marks gaps, static shots, quiet passages, peaks and loose cuts. **Fix peaks** lowers hot sources. Estimates use waveform bins and timeline edits.
- Choose B for roll, Y for slip, U for slide or R for rate stretch, then drag on the timeline. Q ripple-trims the head to the playhead. W ripple-trims the tail.
- Drag the upper corners of a visual clip to fade. **Clip > Video** controls black and transparent fades, stroke and rounded backgrounds. **Clip > Audio > Voice master** creates a copy with EQ, compression, limiting and integrated loudness measurement.

## Edit a sequence

1. Click **Import** or drop files onto the media bin. Click a thumbnail to append it, or drag it to a compatible track. Dropping video with sound onto a visual track creates a linked audio clip. **Clip > Unlink audio and video** separates them.
2. Stack video, images, titles and captions on V tracks. Higher numbers render on top. Drag above the top track to create another layer. Use the plus beside V1 or A1 to add a track. Each track has a lock and mute control, and audio tracks also have solo. Empty tracks can be removed.
3. Drag either clip edge to trim. Drag the audio volume line to change gain. Ctrl-click it to add a keyframe, then move the circular keyframe in time or level. Drag the upper corners to set fades. Waveforms show the decoded peak and RMS envelope.
4. Drag a tile from **Transitions** onto a cut between adjacent clips. Resize its two-sided block by dragging either edge. Select it and press Delete to remove it. Constant power applies to audio.
5. Choose **Text** or **Captions** to add editable layers. Drag a layer in the program monitor to position it. Open **Clip** to edit its text, scale, opacity or position.
6. Click the project title to switch, create, rename or duplicate a project. Project Settings accepts four aspect presets, custom dimensions and decimal frame rates. Save a .mortar file for this library or export a .mortar.zip with original media to move between computers. Opening a v0.2 or v0.3 file creates a sibling .pre-v04.bak before migration. Keep the v0.2 assets directory beside its project.json. Older project data is archived inside the migrated document.
7. Choose **Export**, select MP4/H.264 or WebM/VP8, choose a canvas and frame rate and choose the destination. Optional controls burn captions and normalize audio. The top bar tracks the render. Editing can continue. Cancel discards the temporary file.

| Key or gesture | Action |
| --- | --- |
| V / C | Select and move / razor at the pointer |
| T / S | Add text at the playhead / split selected clip |
| M | Mark selected clip, or the ruler with no clip selected |
| Space, J / K / L | Play or pause, reverse / stop / forward. Repeat J or L up to 8x. Hold K and tap either key for one frame. |
| I / O | Mark the playback and export range |
| Shift+Z, Up / Down | Fit timeline, previous / next cut |
| Shift+D, Space-drag | Bypass grade, pan the Program monitor |
| Delete or Backspace | Delete the selected marker, transition or clip |
| Ctrl+C / X / V / D | Copy, cut, paste at the playhead or duplicate |
| Ctrl+L / Shift+E / Shift+Delete | Link or unlink, toggle enabled state or ripple-delete |
| Ctrl+click or Shift+click | Add or remove clips from the selection |
| Ctrl+Z / Ctrl+Shift+Z or Ctrl+Y | Undo / redo |
| Alt+wheel / Ctrl+wheel | Pointer-anchored zoom / horizontal pan |
| Wheel / Shift+wheel | Scroll tracks / change track height |

Right-click a selection to copy attributes, extract audio, create a compound or export that selection. Double-click a compound to expand it. The Clip inspector adjusts channel routing, pan, gain, fades, normalization, playback direction, pitch preservation and color. The stereo meter beside the transport shows preview levels.

Right-click a music clip and choose **Detect Beats** to mark local onsets. Enable snapping to align clips, cuts and keyframes. With music under a video, choose **Screen Shake on Beats** or **Beat Pulse** on the video. Its Clip inspector lets you select, change or delete each transform keyframe. **Auto-Duck Under Dialogue** on a music clip uses local speech detection on a separate track and writes editable volume ramps.

Click a marker pin to edit its label or color. Keyboard editing shortcuts yield to text fields. Wheel shortcuts apply within the timeline.

## Assistant

“Mark here”, “split here” and “make it 9:16” work locally. Review and keep individual proposed changes. For free-form requests, Settings supports Gemini 2.5 Pro or Flash with a configurable thinking budget, OpenAI, Anthropic, DeepSeek, OpenRouter and a local OpenAI-compatible endpoint. Selected-frame questions use Gemini. Use **Save and test** to check the selected provider. If Google denies access to the Pro model with a 404, Mortar retries using Flash. Windows DPAPI protects provider keys for the current user.

Managed mode opens Google sign-in in the system browser. Text and timeline requests use DeepSeek. Frame inspection uses Gemini Flash, and Gemini Pro reasoning is available in Settings. These operations share the account's monthly allowance. Windows DPAPI protects the desktop session.

Click the microphone or hold Alt+Space outside a text field on main (hold V on 0.9.0) to dictate at the current playhead. Select a timeline clip and generate captions to create word-timed captions. Review suggested filler and pause edits before applying them. On first use Mortar downloads the selected English model. Windows also downloads a verified whisper.cpp CPU runtime. Settings defaults to tiny.en (78 MB) and offers base.en (148 MB). After setup, both dictation and captions run offline and use zero managed credits. In BYOK mode you can explicitly select paid OpenAI Whisper or Deepgram transcription.

## Build and verify

Use Windows x64, Node 22.18+ (or 24+), pnpm, stable Rust MSVC, Visual Studio C++ Build Tools, the Windows SDK and WebView2.

```powershell
pnpm install --frozen-lockfile
pnpm package:win
pnpm test
pnpm test:e2e
```

`pnpm start` builds and opens the desktop editor. The release directory is `release/v0.10.0/`. Run `node tests/startup-close.mjs` for native shutdown with a stalled download and a running FFmpeg child. Run `node scripts/smoke-desktop.mjs --studio6` for font, proxy, adjustment, transition and fade checks. Desktop E2E launches that exact EXE with an isolated library and WebView profile. It decodes synthetic renders to check transition pixels, overlay order and the audio envelope. With pinned tools in `.tools/`, E2E can reuse them. Run `node scripts/smoke-desktop.mjs --cold` to exercise the first-launch media-tool download. Run `node scripts/smoke-desktop.mjs --rhythm` to verify local beat detection, dialogue ducking, assistant review and on-beat preview frames. Run `node scripts/smoke-desktop.mjs --speech` to verify both English models, microphone dictation, word-level captions and pause cleanup. To repeat with networking disabled, set `MORTAR_QA_SPEECH_CACHE` to the `tools/speech` directory from the first test workspace and run the same command.

See [architecture](ARCHITECTURE.md), [contributing](CONTRIBUTING.md) and [third-party notices](THIRD_PARTY.md). Mortar is MIT licensed.

See [RELEASING.md](RELEASING.md) for Windows updater signing and verification.

## Engine and headless tools

The Rust workspace is under crates. The Tauri host has a separate lockfile. Both use the same engine model, integer ticks, validation, session snapshots and trim commands. The editor mirrors its optimistic snapshots into native history. Many gestures still use TypeScript and decimal seconds at the project boundary. The autosave journal retains pending snapshots for recovery.

Run `mortar-cli commands` to see the parameter schemas. `mortar-cli exec trim.slip '{"id":"shot","delta":2}'` reads a plain project from stdin and prints the edited timeline. For MCP, run `mortar-cli mcp` and call `timeline.replace` with a project object to initialize the in-memory session. The WebAssembly command module needs matching wasm-bindgen glue.

Run `mortar-cli movie 1920 1080 30 output.mov` with RGB24 frames on stdin to encode a silent Motion JPEG intermediate. The desktop uses the wgpu compositor with a CPU reference implementation, Web Audio for playback and independent snapshot rendering for export. See [media architecture and measurements](docs/media-08.md).

**Smart match-cut ordering** analyzes movement locally on the selected video clips and proposes a separate picture track. Position a marker named Chorus to target that section. Without a marker Mortar estimates it from beat energy. Asking for close-ups, framing, subjects or lighting sends contact sheets to the configured vision provider and may incur charges. Project files cache the tags and a short edit preference summary. Other Director recipes work locally. The general provider loop uses a compact timeline brief and may request scoped details.

Run `cargo test --release --manifest-path crates/Cargo.toml --features gpu` for GPU parity and `node scripts/smoke-desktop.mjs --native` for packaged Windows checks. See [FilmCraft architecture](https://github.com/storytold/filmcraft/blob/main/docs/architecture.md) and [context engineering guidance](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) for design references.
