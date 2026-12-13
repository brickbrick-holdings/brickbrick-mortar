# BrickBrick Mortar

Mortar is a local-first video editor for Windows x64. It opens a native desktop window with a layered timeline, a program monitor and an assistant that proposes edits for review.

## Run Mortar

Download [Mortar 0.3.0 for Windows x64](https://github.com/brickbrick-holdings/brickbrick-mortar/releases/download/v0.3.0/Mortar-0.3.0-windows-x64.exe) and double-click the portable executable. This release is unsigned. Compare its SHA-256 digest with the [release checksum](https://github.com/brickbrick-holdings/brickbrick-mortar/releases/download/v0.3.0/SHA256SUMS.txt).

Mortar uses the Microsoft Edge WebView2 Evergreen Runtime. On systems missing it, install the [Microsoft runtime](https://developer.microsoft.com/microsoft-edge/webview2/). The first launch downloads and verifies the pinned Gyan FFmpeg essentials archive. For an offline first launch, place compatible Windows x64 `ffmpeg.exe` and `ffprobe.exe` in a `media-tools` folder beside Mortar. Once cached, editing and export run offline. External AI requests require a configured provider.

## Edit a sequence

1. Click **Import** or drop files onto the media bin. Click a thumbnail to append it, or drag it to a compatible track. Dropping video with sound onto a visual track creates a linked audio clip. **Clip > Unlink audio and video** separates them.
2. Stack video, images, titles and captions on V tracks. Higher numbers render on top. Drag above the top track to create another layer. Add tracks using **+ V** and **+ A**. Each track has a lock and mute control, and audio tracks also have solo. Empty tracks can be removed.
3. Drag either clip edge to trim. Drag the audio volume line to change gain. Ctrl-click it to add a keyframe, then move the diamond in time or level. Drag the upper corners to set fades. Waveforms show the decoded peak and RMS envelope.
4. Drag a tile from **Transitions** onto a cut between adjacent clips. Resize its two-sided block by dragging either edge. Select it and press Delete to remove it. Constant power applies to audio.
5. Choose **Text** or **Captions** to add editable layers. Drag a layer in the program monitor to position it. Open **Clip** to edit its text, scale, opacity or position.
6. Click the folder beside the project title to start a sequence or open and save project JSON. Edits also autosave. Project files reference media in the local library. To import v0.2, select its `project.json` beside its `assets` directory. Core placement, source offsets, gains, titles and ruler markers migrate. Archived effects and v0.2 title styling have no v0.3 equivalent.
7. Choose **Export**, select MP4/H.264 or WebM/VP9, pick 1080p or 4K and choose the destination. Optional controls burn captions and normalize audio. The progress bar tracks the local render.

| Key or gesture | Action |
| --- | --- |
| V / C | Select and move / razor at the pointer |
| T / S | Add text at the playhead / split selected clip |
| M | Mark selected clip, or the ruler with no clip selected |
| Space, J / K / L | Play or pause, reverse / stop / forward |
| Delete or Backspace | Delete the selected marker, transition or clip |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo |
| Alt+wheel / Ctrl+wheel | Pointer-anchored zoom / horizontal pan |
| Wheel / Shift+wheel | Scroll tracks / change track height |

Click a marker pin to edit its label or color. Keyboard editing shortcuts yield to text fields. Wheel shortcuts apply within the timeline.

## Assistant

“Mark here”, “split here” and “make it 9:16” work locally. Review and keep individual proposed changes. For free-form requests, Settings supports OpenAI, Anthropic, DeepSeek, OpenRouter and a local OpenAI-compatible endpoint. Speech uses OpenAI Whisper or Deepgram. Selected-frame questions use Gemini. Provider keys are encrypted with Windows DPAPI for the current user. Requested transcription sends audio to the chosen speech provider and a frame question sends that frame to Gemini.

## Build and verify

Use Windows x64, Node 22.18+ (or 24+), pnpm, stable Rust MSVC, Visual Studio C++ Build Tools, the Windows SDK and WebView2.

```powershell
pnpm install --frozen-lockfile
pnpm package:win
pnpm test
pnpm test:e2e
```

`pnpm start` builds and opens the desktop editor. The release directory is `release/v0.3.0/`. Desktop E2E launches that exact EXE with an isolated library and WebView profile. It decodes synthetic renders to check transition pixels, overlay order and the audio envelope. With pinned tools in `.tools/`, E2E can reuse them. Run `node scripts/smoke-desktop.mjs --cold` to exercise the first-launch download.

See [architecture](ARCHITECTURE.md), [contributing](CONTRIBUTING.md) and [third-party notices](THIRD_PARTY.md). Mortar is MIT licensed.
