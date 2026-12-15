import { execFileSync } from "node:child_process";
import { readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export async function writeNotices(destination) {
  const sections = [
    await readFile("THIRD_PARTY.md", "utf8"),
    await readFile("LICENSE", "utf8"),
  ];
  async function entry(name, version, license, url, dir, extra = []) {
    const files = new Set(extra.filter(Boolean));
    for (const d of await readdir(dir, { withFileTypes: true })) {
      if (!/^(licen[sc]e|copying|notice|ofl)([._-]|$)/i.test(d.name)) continue;
      if (d.isFile()) files.add(d.name);
      else if (d.isDirectory())
        for (const f of await readdir(join(dir, d.name), {
          withFileTypes: true,
        }))
          if (f.isFile()) files.add(join(d.name, f.name));
    }
    const texts = await Promise.all(
      [...files].sort().map((p) => readFile(resolve(dir, p), "utf8")),
    );
    sections.push(
      [name + " " + version, license || "", url || "", ...texts]
        .filter(Boolean)
        .join("\n"),
    );
  }
  const metadata = JSON.parse(
    execFileSync(
      "cargo",
      [
        "metadata",
        "--locked",
        "--format-version",
        "1",
        "--filter-platform",
        "x86_64-pc-windows-msvc",
        "--manifest-path",
        "src-tauri/Cargo.toml",
      ],
      { encoding: "utf8", maxBuffer: 50_000_000, windowsHide: true },
    ),
  );
  for (const pkg of metadata.packages.sort((a, b) =>
    a.name.localeCompare(b.name),
  ))
    if (pkg.source)
      await entry(
        pkg.name,
        pkg.version,
        pkg.license,
        pkg.repository,
        dirname(pkg.manifest_path),
        [pkg.license_file],
      );
  const visited = new Set();
  async function visit(dir) {
    dir = await realpath(dir);
    if (visited.has(dir)) return;
    visited.add(dir);
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    if (!pkg.private)
      await entry(pkg.name, pkg.version, pkg.license, pkg.homepage, dir);
    for (const dep of Object.keys(pkg.dependencies || {}).sort()) {
      const search = [
        join(dir, "node_modules", dep),
        join(
          dir.slice(0, dir.lastIndexOf("node_modules")),
          "node_modules",
          dep,
        ),
        resolve("apps/web/node_modules", dep),
      ];
      let installed;
      for (const candidate of search)
        try {
          installed = await realpath(candidate);
          break;
        } catch {}
      if (!installed)
        throw Error(
          "Missing dependency notices for " + dep + " used by " + pkg.name,
        );
      await visit(installed);
    }
  }
  await visit(resolve("apps/web"));
  for (const family of (await readdir("src-tauri/fonts")).sort())
    sections.push(
      family +
        "\n" +
        (await readFile(join("src-tauri/fonts", family, "OFL.txt"), "utf8")),
    );
  await writeFile(destination, sections.join("\n\n" + "=".repeat(72) + "\n\n"));
}
