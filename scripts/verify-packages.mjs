import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { createHash, createPublicKey, verify } from "node:crypto";
import pkg from "../package.json" with { type: "json" };
const dir = "release/v" + pkg.version + "/";
const publicKey = createPublicKey({
  key: {
    kty: "OKP",
    crv: "Ed25519",
    x: (await readFile("src-tauri/update-public-key.txt", "utf8")).trim(),
  },
  format: "jwk",
});
const hashes = [];
const files = (await readdir(dir)).filter((n) => n !== "SHA256SUMS.txt").sort();
for (const name of files) {
  const data = await readFile(dir + name);
  const hash = createHash("sha256").update(data).digest("hex");
  hashes.push(hash + "  " + name);
  if (name.endsWith(".wasm")) assert.ok(WebAssembly.validate(data));
}
for (const arch of ["x64", "arm64"]) {
  const manifest = JSON.parse(
    await readFile(
      dir + (arch === "x64" ? "latest.json" : "latest-arm64.json"),
      "utf8",
    ),
  );
  assert.ok(
    verify(
      null,
      Buffer.from("mortar-release\n" + manifest.details),
      publicKey,
      Buffer.from(manifest.detailsSignature, "base64"),
    ),
  );
  const details = JSON.parse(manifest.details);
  assert.equal(details.version, pkg.version);
  assert.equal(details.arch, arch);
  assert.ok(details.highlights.length >= 3);
  for (const [target, entry] of Object.entries(details.targets)) {
    const path = "Mortar-" + pkg.version + "-" + target;
    assert.ok(hashes.includes(entry.sha256 + "  " + path));
    assert.equal((await readFile(dir + path)).length, entry.size);
  }
  const name = "Mortar-" + pkg.version + "-windows-" + arch + ".exe";
  const data = await readFile(dir + name);
  assert.equal(manifest.size, data.length);
  assert.equal(manifest.version, pkg.version);
  assert.ok(hashes.includes(manifest.sha256 + "  " + name));
  const message = Buffer.from(
    [
      "mortar-windows-" + arch,
      pkg.version,
      data.length,
      manifest.sha256,
      "",
    ].join("\n"),
  );
  assert.ok(
    verify(null, message, publicKey, Buffer.from(manifest.signature, "base64")),
  );
}
await writeFile(dir + "SHA256SUMS.txt", hashes.join("\n") + "\n");
console.log(
  "Verified both updater signatures and hashed",
  files.length,
  "files",
);
