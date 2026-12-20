import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const build = spawnSync(
  "rustc",
  [
    "--crate-type=cdylib",
    "--edition=2021",
    "--target=wasm32-unknown-unknown",
    "-Copt-level=3",
    "-Cpanic=abort",
    "-Cstrip=symbols",
    "crates/mortar-codecs/src/isolation.rs",
    "-o",
    "apps/web/public/voice.wasm",
  ],
  { cwd: root, stdio: "inherit" },
);
if (build.status !== 0) {
  console.error(
    "Install the voice target with rustup target add wasm32-unknown-unknown",
  );
  process.exit(1);
}
