import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { arch, platform } from "node:os";
import { writeNotices } from "./release-notices.mjs";
import pkg from "../package.json" with { type: "json" };
if (platform() !== "win32" || arch() !== "x64")
  throw new Error("Build the portable release on Windows x64");
const name = "Mortar-" + pkg.version + "-windows-x64.exe";
const dir = resolve("release", "v" + pkg.version);
await mkdir(dir, { recursive: true });
const dest = resolve(dir, name);
await copyFile("src-tauri/target/release/mortar.exe", dest);
const hash = createHash("sha256");
for await (const chunk of createReadStream(dest)) hash.update(chunk);
const checksum = hash.digest("hex") + "  " + name + "\n";
await writeFile(resolve(dir, "SHA256SUMS.txt"), checksum);
console.log(dest, checksum.trim());

await writeNotices(resolve(dir, "THIRD-PARTY-NOTICES.txt"));
