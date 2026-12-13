const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");
const { Readable, Transform } = require("node:stream");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);
const version = "9.1";
const download =
  "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip";
const sha256 =
  "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd";

function pair(dir) {
  return ["ffmpeg.exe", "ffprobe.exe"].map((name) => path.join(dir, name));
}
async function available(files) {
  try {
    for (const file of files)
      await run(file, ["-version"], { windowsHide: true, timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

async function mediaTools(appData, portableDir, progress) {
  const cache = path.join(appData, "media-tools", "ffmpeg-" + version);
  const overrides = [process.env.FFMPEG_PATH, process.env.FFPROBE_PATH];
  if (overrides.every(Boolean) && (await available(overrides)))
    return overrides;
  if (
    portableDir &&
    (await available(pair(path.join(portableDir, "media-tools"))))
  )
    return pair(path.join(portableDir, "media-tools"));
  if (await available(pair(cache))) return pair(cache);
  const parent = path.dirname(cache);
  await fsp.mkdir(parent, { recursive: true });
  const temp = await fsp.mkdtemp(path.join(parent, "install-"));
  try {
    const archive = path.join(temp, "tools.zip"),
      bin = path.join(temp, "bin");
    await fsp.mkdir(bin);
    progress("Downloading media tools for first use…");
    const res = await fetch(download, { signal: AbortSignal.timeout(600000) });
    if (!res.ok || !res.body)
      throw Error("Media tools download returned HTTP " + res.status);
    const total = Number(res.headers.get("content-length")),
      hash = createHash("sha256");
    let bytes = 0,
      last = -1;
    const meter = new Transform({
      transform(chunk, encoding, cb) {
        bytes += chunk.length;
        hash.update(chunk);
        const pct = total ? Math.floor((bytes * 100) / total) : 0;
        if (pct !== last) {
          last = pct;
          progress("Downloading media tools: " + pct + "%");
        }
        cb(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(res.body),
      meter,
      fs.createWriteStream(archive, { flags: "wx" }),
    );
    if (hash.digest("hex") !== sha256)
      throw Error("Media tools checksum did not match the release manifest.");
    progress("Preparing native FFmpeg and FFprobe…");
    const unpack = [
      "$ErrorActionPreference='Stop'",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      "$archive=[IO.Compression.ZipFile]::OpenRead($env:CUTROOM_SETUP_ARCHIVE)",
      "try { foreach ($name in 'ffmpeg.exe','ffprobe.exe') { $entry=$archive.Entries | Where-Object FullName -Like ('*/bin/'+$name) | Select-Object -First 1; if (!$entry) { throw 'Missing executable' }; [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,[IO.Path]::Combine($env:CUTROOM_SETUP_BIN,$name)) } } finally { $archive.Dispose() }",
    ].join("; ");
    await run(
      path.join(
        process.env.SystemRoot,
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      ["-NoProfile", "-NonInteractive", "-Command", unpack],
      {
        windowsHide: true,
        timeout: 180000,
        env: {
          ...process.env,
          CUTROOM_SETUP_ARCHIVE: archive,
          CUTROOM_SETUP_BIN: bin,
        },
      },
    );
    if (!(await available(pair(bin))))
      throw Error("Extracted media tools did not start.");
    // Replace only these two derived files. A previous interrupted install can be repaired.
    await fsp.mkdir(cache, { recursive: true });
    for (const name of ["ffmpeg.exe", "ffprobe.exe"])
      await fsp.rename(path.join(bin, name), path.join(cache, name));
    return pair(cache);
  } finally {
    await fsp.rm(temp, { recursive: true, force: true });
  }
}
module.exports = { mediaTools, download, sha256 };
