# Desktop architecture

## Process and storage

Tauri v2 hosts the bundled React application in WebView2. Rust commands handle native dialogs, local file access, media processes, render progress events, assistant requests and Windows DPAPI. Production editing uses Tauri IPC and scoped asset URLs. The app-local data directory holds `project.json`, asset directories, the tool cache and the encrypted provider settings. `MORTAR_DATA_DIR` overrides the library for isolated testing.

## Timeline

The schemaVersion 4 document stores integer positions at a project-defined frame rate from 1 to 240 fps. Compound clips contain their own tracks and transitions. Preview and export flatten the same trimmed composition. Recent projects use independently saved snapshots. Portable archives contain project JSON, a media manifest and originals. Import rebuilds derivatives and remaps media references. Each track is visual or audio. The visual order in the document runs bottom to top. Linked clips share an edit group while retaining independent markers and audio controls. Markers and gain points on a clip are clip-relative. Seams reference both neighboring clip IDs. Moving, trimming or splitting a clip revalidates its seams. React applies edits through Immer and records project snapshots for undo. The native save command validates and atomically writes an expected revision.

## Media

Rust ingests each original into a temporary asset directory, probes it, produces a thumbnail and scrub proxy where applicable, and streams decoded mono samples into normalized peak and RMS bins. A completed import becomes visible through a rename. The renderer plays scoped local derivatives and opens originals for export. Native commands include `import_media`, `probe_media`, `media_paths`, `extract_frame`, `waveform_peaks`, `save_project`, `load_project` and `export_project`.

The canvas composites the active visual tracks in order. Audio media elements feed a stereo split, routing matrix, gain stage and stereo analyzers. Reverse proxy generation reads the source backwards in bounded chunks. Per-frame gain ramps apply interpolated dB controls, fades and constant-power transition coefficients. During reverse shuttle the monitor seeks in reverse with audio paused.

## Export

Rust builds FFmpeg filters for enabled tracks, translation, scale, opacity, titles, sample-rate conversion, envelope gain, fades and mixing. A transition borrows the outgoing tail and incoming head from within each neighboring clip and stretches just those handles over the transition. This keeps cuts and total sequence duration fixed even for full-length sources. Preview uses the same handle timing. Visual seams use xfade, including a centered dip-to-black expression. Audio seams use acrossfade with quarter-sine curves. Progress events report encoded time. A successful job atomically publishes its output.

## Assistant

Settings and HTTP requests live in Rust. The renderer validates structured editing proposals and scopes destructive operations to a captured selection. Users can review changes and a changed project invalidates a stale proposal. Native code extracts audio in bounded chunks and decodes individual frames for requested provider operations. BYOK credentials and managed session tokens use user-scoped DPAPI storage. Managed sign-in binds the system browser callback with state and PKCE. The native client requires TLS 1.3 for the fixed BrickBrick service origin.

The microphone worklet supplies mono PCM to Rust. For captions, FFmpeg decodes the selected source range to 16 kHz mono. Both operations invoke a verified whisper.cpp executable with word timing enabled. The native cache holds the pinned engine archive and model, and installation checks their SHA-256 digests before use. In managed mode speech always uses this local path.
