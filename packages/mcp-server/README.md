# Mortar MCP

Build with `cargo build --release --manifest-path crates/Cargo.toml -p mortar-cli` in the repository root. Run `mortar-cli mcp --project path/to/edit.mortar` to work with a local snapshot. Without a file, open the first project with `timeline.replace`.

Use tools/list and resources/list to discover available operations. Resources include the project outline, changes from recent revisions, and shot data. Mutations update the session in memory, with history.undo and history.redo. Closing the process discards the session. Edits do not write back to the file or a running desktop editor.

## Local HTTP

Run `mortar-cli mcp --http --project path/to/edit.mortar` for a single local session. The CLI reports the ephemeral 127.0.0.1 port and the path of a private, temporary bearer file on standard error. Load its contents directly into the client's Authorization bearer header. Keep the file out of logs and source control. The credential is random for every invocation and expires when the process exits. A forced termination can leave an inactive file behind.

POST a single JSON-RPC message to the reported /mcp route with application/json. The server returns JSON for requests and 202 for notifications. GET streaming is unsupported. Requests use a matching loopback Host. A supplied Origin must match the reported HTTP origin. The size limit is 8 MiB.

## Editorial tools

Use `macro_story_cut` with `assetIds`, `targetSeconds`, `prompt` and an optional `musicAssetId` to assemble a new sequence. Open with the local library for measured loudness and shot matching.

Use `macro.grade_project` with a `prompt` to grade unlocked footage across the timeline, or `macro.story_cut` to assemble a story from the bin. Other editing tools include `macro.pacing`, `macro.beat_montage`, `macro.jl_cut`, `macro.broll_on_transcript` and `macro.mix_and_level`. Pass clip IDs in `ids`. A split edit accepts `direction` (J or L) and `frames`. A montage requires indexed shots and beats. A cutaway requires a selected visual clip, existing dialogue transcription and an optional `phrase`.

Pass `--library path/to/MortarData` at launch for transcript and loudness tools. This explicitly enables reading local source audio and transcript sidecars for asset IDs in the project. Only use a trusted project and client. Mix and level uses the export bus, energy-based activity detection and editable music gain keys. The target is -16 LUFS subject to the master range and peak ceiling.

Run `pnpm --filter @mortar/mcp-server test` after building the CLI.
