# BrickBrick Mortar

A local-first desktop video editor with six editable tracks, a live program monitor and native FFmpeg rendering. Import footage, split and trim clips, place titles on the canvas and export the sequence on your own machine.

## Run on Windows

Download [**Mortar-0.2.0-windows-x64.exe**](https://github.com/brickbrick-holdings/brickbrick-mortar/releases/download/v0.2.0/Mortar-0.2.0-windows-x64.exe) and double-click it. It opens its own desktop window. Node, pnpm and a browser are unnecessary. This build is unsigned. The release includes a SHA-256 checksum.

On first launch Mortar downloads FFmpeg and FFprobe once, verifies the archive, and caches the tools in your user profile. Editing and export work offline afterward. For an offline first launch, put compatible Windows x64 `ffmpeg.exe` and `ffprobe.exe` in a `media-tools` folder next to the portable executable. Keep the executable and that folder together. Project data stays in the user's Mortar application-data directory.

Open the folder control beside the project title to save or reopen a sequence JSON file or start a 30 or 60 fps timeline. Project files reference the originals in the local media library. To upgrade an existing desktop library, open the folder control, choose **Import a previous desktop library**, and select its projects folder. Mortar copies the media and reopens the copy.

## First edit

1. Open the supplied **Lunar field study** sequence. Select a clip in the timeline to open its controls.
2. Drop media in the bin or click **+ Import**. Click an asset to append it, or drag it into an unlocked, compatible track.
3. Click the ruler to scrub. **S** splits a selected clip at the playhead. Drag the clip edges to trim. **Delete** removes a clip and **Shift+Delete** closes the gap on that track. Use **Ctrl+Z** and **Ctrl+Shift+Z** for undo and redo.
4. Open **Text** and click **Add title** or **Add caption**. Edit the typeface, weight, size, color, background, or fade, slide and pop entrance in the inspector. Drag the selected layer on the monitor, drag its corner to scale, or Alt-drag to rotate.
5. Click **Export**, select the output settings, and render. Use the download control to save the result. The local project autosaves independently of the export.

The editor imports MP4, MOV, WebM, MP3, WAV, PNG, JPG and a static subset of SVG. Native proxies power scrubbing, audio peaks appear on the timeline, and originals feed final rendering. Output options include MP4/H.264 and WebM/VP9, 1080p or 4K, landscape, portrait or square, caption burn-in, and audio normalization.

## Build from source

Use Node 22.18 or newer, pnpm 11.25.0 and native FFmpeg 7 or newer with FFprobe, H.264, AAC, VP9 and Opus. Fonts for title rendering must be available to the operating system. On Windows an optional local `.tools/` directory can hold the two native executables. You can also set `FFMPEG_PATH` and `FFPROBE_PATH` using `.env.example`.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

To build the portable app on Windows x64, run `pnpm package:win`. The executable is written under `release/`. To run the developer interface, use `pnpm start` and open `http://127.0.0.1:4617`. `pnpm dev` runs the API and Vite with hot reload.

## Assistant and review

Type `mark here` or `Make it 9:16` in Assistant. Click **Review changes** to see the patches on the timeline. Toggle individual regions, then keep the selection or revert it. Pending proposals use the exact project version that generated them. The card's Undo restores a kept edit while it is still the latest change.

Open **Settings / Keys** for free-form instructions. Select a reasoning provider, enter a supported model ID and supply your own key. Local OpenAI-compatible endpoints work on loopback, including LM Studio and Ollama with a loaded model. Gemini analyzes keyframes and audio for event searches. OpenAI Whisper or Deepgram supplies timestamped words for captions, speech cleanup and microphone dictation. The Windows desktop stores settings with Electron's OS-backed encryption. The standalone development server keeps keys in memory. Keys are excluded from project files.

Select a clip to scope an edit. Hold **V** or click the microphone to dictate. The playhead position at the start of dictation accompanies the message when sent. Enable **Soften jump cuts** for alternating punch-ins and short audio blends. Paste a script in **Media → Script for takes**, request a comp, then switch alternate takes in **Clip → Take lanes**. B-roll matching uses Gemini descriptions of imported visuals. Enable indexing in Settings to compute descriptions during import, or generate them on demand during matching. An event counter follows matching timeline markers in both preview and export.

Manual editing and the built-in aspect, marker, split, music and normalization commands run locally. Other requests send the relevant text, speech, or sampled media to the providers you configure. Provider charges and model availability depend on your account. Timeline branching and MCP belong to a later release.

[Architecture](ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [Asset credits and third-party notices](THIRD_PARTY.md) · [MIT license](LICENSE)
