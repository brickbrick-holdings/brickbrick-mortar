# Contributing

Install the tools listed in the README and run `pnpm install --frozen-lockfile`. Work from the repository root.

- Put shared edit semantics and validation in `packages/timeline-schema`. Keep the preview and exporter consistent whenever a timeline property changes.
- Import through the local media API. Store originals, derived proxies and finished renders outside Git.
- Run `pnpm build` and `pnpm test` before submitting changes. For browser integration checks, install Chromium with `pnpm exec playwright install chromium`, then run `pnpm test:e2e`. Set `CUTROOM_TEST_CHROME` to use an existing Chromium executable.
- Verify that a desktop change works in a packaged Windows build. The Windows packager runs via `pnpm package:win`.
- Provide asset provenance and redistribution terms for new example footage. Keep credentials and user media out of patches.

Use your own Git identity for contributions. Founder-authored release commits use Abhimanyu Khurana's GitHub account, `abhikhur27`.
