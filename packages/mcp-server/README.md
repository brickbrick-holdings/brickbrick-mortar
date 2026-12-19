# Mortar MCP over stdio

Build with `cargo build --release --manifest-path crates/Cargo.toml -p mortar-cli` in the repository root. Run `mortar-cli mcp --project path/to/edit.mortar` to work with a local snapshot. Without a file, open the first project with `timeline.replace`.

Use tools/list and resources/list to discover available operations. Resources include the project outline, changes from recent revisions, and shot data. Mutations update the session in memory, with history.undo and history.redo. Closing the process discards the session. File writes, HTTP and desktop synchronization are unavailable in this build.

Run `pnpm --filter @mortar/mcp-server test` after building the CLI.
