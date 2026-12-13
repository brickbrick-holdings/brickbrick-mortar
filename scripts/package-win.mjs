import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  mkdir,
  copyFile,
  cp,
  writeFile,
  readFile,
  rm,
  readdir,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { build as bundle } from "esbuild";
import { build, Platform, Arch } from "electron-builder";

if (process.platform !== "win32" || process.arch !== "x64")
  throw Error("Build this release on Windows x64.");
const root = fileURLToPath(new URL("../", import.meta.url)),
  stage = path.join(root, ".tools", "desktop-stage"),
  shell = path.join(stage, "app"),
  studio = path.join(stage, "studio");
await rm(stage, { recursive: true, force: true });
await mkdir(shell, { recursive: true });
await mkdir(studio);
const manifest = JSON.parse(
  await readFile(path.join(root, "package.json"), "utf8"),
);
await writeFile(
  path.join(shell, "package.json"),
  JSON.stringify({
    name: "brickbrick-cutroom",
    productName: "Cutroom",
    version: manifest.version,
    description: "A local-first multi-track video editor",
    author: "BrickBrick LLC",
    license: "MIT",
    main: "main.cjs",
  }),
);
for (const f of ["main.cjs", "media-tools.cjs", "startup.html"])
  await copyFile(path.join(root, "apps/desktop", f), path.join(shell, f));
await cp(path.join(root, "apps/web/dist"), path.join(studio, "apps/web/dist"), {
  recursive: true,
});
await cp(path.join(root, "examples"), path.join(studio, "examples"), {
  recursive: true,
});
await copyFile(path.join(root, "LICENSE"), path.join(studio, "LICENSE"));
await copyFile(
  path.join(root, "THIRD_PARTY.md"),
  path.join(studio, "THIRD_PARTY.md"),
);
// Keep original notices alongside the bundled JavaScript, fonts and native module.
const packages = path.join(root, "node_modules", ".pnpm"),
  notices = path.join(studio, "notices");
await mkdir(notices);
for (const dir of await readdir(packages, { withFileTypes: true })) {
  if (!dir.isDirectory() || !dir.name.includes("@")) continue;
  const prefix = dir.name
    .split("@")
    .slice(0, dir.name.startsWith("@") ? 2 : 1)
    .join("@")
    .replace("+", "/");
  const pkg = path.join(packages, dir.name, "node_modules", prefix);
  const names = await readdir(pkg).catch(() => []);
  for (const name of names.filter((n) =>
    /^(licen[cs]e|copying|ofl|notice)(\.|$)/i.test(n),
  )) {
    await copyFile(
      path.join(pkg, name),
      path.join(notices, dir.name.slice(0, 90) + "-" + name),
    ).catch((e) => {
      if (e.code !== "EISDIR") throw e;
    });
  }
}
const require = createRequire(path.join(root, "apps/server/package.json")),
  resvg = require.resolve("@resvg/resvg-js"),
  native = createRequire(resvg).resolve("@resvg/resvg-js-win32-x64-msvc");
const { Resvg } = require("@resvg/resvg-js");
const svg = await readFile(path.join(root, "apps/desktop/icon.svg"), "utf8");
const icons = [16, 32, 48, 64, 128, 256].map((size) => ({
  size,
  png: new Resvg(svg, { fitTo: { mode: "width", value: size } })
    .render()
    .asPng(),
}));
const header = Buffer.alloc(6 + 16 * icons.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(icons.length, 4);
let offset = header.length;
for (const [i, { size, png }] of icons.entries()) {
  const at = 6 + 16 * i;
  header[at] = header[at + 1] = size % 256;
  header.writeUInt16LE(1, at + 4);
  header.writeUInt16LE(32, at + 6);
  header.writeUInt32LE(png.length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += png.length;
}
const icon = path.join(stage, "cutroom.ico");
await writeFile(icon, Buffer.concat([header, ...icons.map((i) => i.png)]));
await mkdir(path.join(studio, "native"));
await copyFile(native, path.join(studio, "native", "resvg.node"));
await bundle({
  entryPoints: [path.join(root, "apps/server/src/index.ts")],
  outfile: path.join(studio, "server.mjs"),
  platform: "node",
  format: "esm",
  target: "node22",
  bundle: true,
  sourcemap: false,
  banner: {
    js: "import {createRequire as cutroomRequire} from 'node:module';const require=cutroomRequire(import.meta.url);",
  },
  plugins: [
    {
      name: "cutroom-resvg-binding",
      setup(build) {
        build.onResolve({ filter: /^\.\/js-binding\.js$/ }, (args) =>
          args.importer.includes("resvg-js")
            ? { path: "./native/resvg.node", external: true }
            : null,
        );
      },
    },
  ],
});
await build({
  targets: Platform.WINDOWS.createTarget(["portable"], Arch.x64),
  publish: "never",
  config: {
    appId: "org.brickbrick.cutroom",
    productName: "Cutroom",
    electronVersion: manifest.devDependencies.electron,
    directories: { app: shell, output: path.join(root, "release") },
    extraResources: [{ from: studio, to: "studio" }],
    npmRebuild: false,
    win: { target: "portable", icon, signExecutable: false },
    portable: { artifactName: "Cutroom-${version}-windows-x64.exe" },
  },
});
