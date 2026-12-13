# Contributing

Install the Windows toolchain in the README. Keep edit semantics in `apps/web/src/studio/model.ts` and native validation in `src-tauri/src/model.rs`. Update the preview and FFmpeg graph together when changing render behavior.

Run `pnpm install --frozen-lockfile`, `pnpm package:win`, `pnpm test` and `pnpm test:e2e`. The desktop test uses the installed WebView2 runtime and an isolated temporary library. Include asset provenance for contributed footage. Keep credentials and user media out of patches.

Use your own Git identity for contributions. Founder-authored releases use Abhimanyu Khurana's GitHub account, `abhikhur27`.
