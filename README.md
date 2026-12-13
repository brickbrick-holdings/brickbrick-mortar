# BrickBrick Cutroom

A local-first desktop video editor with six editable tracks, a live program monitor and native FFmpeg rendering. Import footage, split and trim clips, place titles on the canvas and export the sequence on your own machine.

## Run on Windows

Download **Cutroom-0.1.0-windows-x64.exe** from the [GitHub release](https://github.com/brickbrick-holdings/brickbrick-cutroom/releases/tag/v0.1.0) and double-click it. It opens its own desktop window. Node, pnpm and a browser are unnecessary. This build is unsigned. The release includes a SHA-256 checksum.

On first launch Cutroom downloads FFmpeg and FFprobe once, verifies the archive, and caches the tools in your user profile. Editing and export work offline afterward. For an offline first launch, put compatible Windows x64 `ffmpeg.exe` and `ffprobe.exe` in a `media-tools` folder next to the portable executable. Keep the executable and that folder together. Project data stays in the user's Cutroom application-data directory.

Open the folder control beside the project title to save or reopen a sequence JSON file or start a 30 or 60 fps timeline. Project files reference the originals in the local media library.

## First edit

1. Open the supplied **Lunar field study** sequence. Select a clip in the timeline to open its controls.
2. Drop media in the bin or click **Import media**. Click an asset to append it, or drag it into an unlocked, compatible track.
3. Click the ruler to scrub. **S** splits a selected clip at the playhead. Drag the clip edges to trim. **Delete** removes a clip and **Shift+Delete** closes the gap on that track. Use **Ctrl+Z** and **Ctrl+Shift+Z** for undo and redo.
4. Click **Add title** or **Add caption**. Edit the typeface, weight, size, color, background, or fade, slide and pop entrance in the inspector. Drag the selected layer on the monitor, drag its corner to scale, or Alt-drag to rotate.
5. Click **Export**, select the output settings, and render. Use the download control to save the result. The local project autosaves independently of the export.

The editor imports MP4, MOV, WebM, MP3, WAV, PNG, JPG and a static subset of SVG. Native proxies power scrubbing, audio peaks appear on the timeline, and originals feed final rendering. Output options include MP4/H.264 and WebM/VP9, 1080p or 4K, landscape or portrait, caption burn-in, and audio normalization.

## Build from source

Use Node 22.18 or newer, pnpm 11.25.0 and native FFmpeg 7 or newer with FFprobe, H.264, AAC, VP9 and Opus. Fonts for title rendering must be available to the operating system. On Windows an optional local `.tools/` directory can hold the two native executables. You can also set `FFMPEG_PATH` and `FFPROBE_PATH` using `.env.example`.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

To build the portable app on Windows x64, run `pnpm package:win`. The executable is written under `release/`. To run the developer interface, use `pnpm start` and open `http://127.0.0.1:4617`. `pnpm dev` runs the API and Vite with hot reload.

## Scope

Phase 1 delivers the manual editor. The AI Director, BYOK model routing, transcription, voice commands, proposals, take comping, branching and MCP integrations belong to subsequent phases. No provider key is needed for the editor.

[Architecture](ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [Asset credits and third-party notices](THIRD_PARTY.md) · [MIT license](LICENSE)
