import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import { readFile, writeFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import pkg from "../package.json" with { type: "json" };
const arch = process.argv[2] === "arm64" ? "arm64" : "x64";
const version = pkg.version,
  dir = "release/v" + version,
  file = dir + "/Mortar-" + version + "-windows-" + arch + ".exe";
let input = "";
process.stdin.setEncoding("utf8");
for await (const s of process.stdin) input += s;
const key = createPrivateKey({
  key: Buffer.from(input.trim(), "base64"),
  type: "pkcs8",
  format: "der",
});
input = "";
const pub = createPublicKey(key);
if (
  pub.export({ format: "jwk" }).x !==
  (await readFile("src-tauri/update-public-key.txt", "utf8")).trim()
)
  throw Error("Signing identity mismatch");
const size = (await stat(file)).size,
  hash = createHash("sha256");
for await (const data of createReadStream(file)) hash.update(data);
const sha256 = hash.digest("hex"),
  message = Buffer.from(
    ["mortar-windows-" + arch, version, size, sha256, ""].join("\n"),
  ),
  signature = sign(null, message, key);
if (!verify(null, message, pub, signature))
  throw Error("Manifest verification failed");
// Keep the portable signature readable by every previous Windows updater.
const targets = {};
for (const platform of [
  "windows-" + arch + "-setup.exe",
  "linux-" + arch + ".AppImage",
  "macos-universal.dmg",
]) {
  const name = "Mortar-" + version + "-" + platform;
  const data = await readFile(dir + "/" + name);
  targets[platform] = {
    size: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
}
const highlights = (await readFile("CHANGELOG.md", "utf8"))
  .split(/^## /m)[1]
  .split(/\r?\n/)
  .filter((s) => s.startsWith("- "))
  .slice(0, 5)
  .map((s) => s.slice(2));
const details = JSON.stringify({ version, arch, targets, highlights });
const detailsSignature = sign(
  null,
  Buffer.from("mortar-release\n" + details),
  key,
).toString("base64");
await writeFile(
  dir + (arch === "arm64" ? "/latest-arm64.json" : "/latest.json"),
  JSON.stringify(
    {
      version,
      size,
      sha256,
      details,
      detailsSignature,
      signature: signature.toString("base64"),
    },
    null,
    2,
  ) + "\n",
);
console.log("Verified update manifest for", version, sha256);
