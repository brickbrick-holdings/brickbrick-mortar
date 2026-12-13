# Architecture

## Desktop process

The portable Windows executable opens an Electron window and starts the local Fastify service on a free loopback port. The desktop session adds a random access token only to requests for that origin. Renderer scripts run in a sandbox with context isolation and no Node integration. Closing the desktop application shuts down its service and media jobs. The developer server is a separate entry point on port 4617.

## Project format

`packages/timeline-schema` defines version 1 of the project document using Zod. Clip positions, lengths and markers use integer project frames. Source offsets use seconds. Assets, clips and markers have stable IDs. Each project contains video, overlay, graphics, captions, audio and music tracks. Validation checks references, source limits, track compatibility and overlaps.

A manual operation changes the project through the Zustand store with Immer. Zundo records project snapshots for undo and redo. Playback time and selection stay outside that history. A debounced save uses the last acknowledged revision. The server verifies asset metadata and uses a temporary file and rename before acknowledging a new revision. A stale editor gets HTTP 409.

## Media lifecycle

Fastify accepts one multipart file per import. Multi-select in the editor queues imports. FFprobe identifies streams and duration. FFmpeg creates a scrub proxy or audio proxy, a representative thumbnail and audio peak samples where applicable. The SVG importer rasterizes an allowed subset. Each asset directory contains the original or sanitized raster, derivatives and metadata.

The canvas draws the active visual clips and text at each frame. Media elements follow the timeline clock. Muting hides or silences an entire track. The renderer translates the saved project into a local FFmpeg filter graph, mixes audio, renders text into transparent layers, and atomically publishes the finished file. Only one export runs at a time.

## Local API

| Endpoint | Purpose |
| --- | --- |
| GET /api/project | Project and revision |
| PUT /api/project | Validate and save a revision |
| POST /api/assets | Import one multipart file |
| GET /api/assets/:id/proxy | Seekable preview media |
| GET /api/assets/:id/thumb | Visual thumbnail |
| GET /api/assets/:id/frame?at=2 | Sample frame in seconds |
| GET /api/assets/:id/waveform | Audio peaks |
| POST /api/exports | Start a render of the specified saved revision |
| GET /api/exports/:id | Render state |
| GET /api/exports/:id/file | Download a completed render |

Mutating requests require the local client header. The server checks inbound Host and Origin and listens on loopback. Desktop requests additionally require the per-launch token. The future MCP package will share the same project operations.
