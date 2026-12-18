import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
export async function check({ root, invoke, page }) {
  assert.equal(await invoke("legacy_media"), false);
  const path = join(root, "fixture-eight.mp4");
  execFileSync(
    resolve(".tools/ffmpeg.exe"),
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=640x360:rate=30:duration=3",
      "-f",
      "lavfi",
      "-i",
      "sine=duration=3:frequency=880:sample_rate=48000",
      "-ac",
      "2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      path,
    ],
    { windowsHide: true },
  );
  const gpu = await invoke("graphics_driver");
  console.log("Device", gpu);
  const media = await invoke("import_media", { path });
  assert.equal(media.width, 640);
  assert.ok(media.peaks.length > 50 && Math.max(...media.peaks) > 0.03);
  for (const ext of ["mov", "wav", "mp3", "webm"]) {
    const name = join(root, "take." + ext);
    execFileSync(
      resolve(".tools/ffmpeg.exe"),
      [
        "-v",
        "error",
        "-i",
        path,
        "-t",
        "1",
        ...(["wav", "mp3"].includes(ext)
          ? ["-vn", "-ar", "44100", "-ac", "1"]
          : ext === "mov"
            ? ["-c", "copy"]
            : ["-c:v", "libvpx", "-deadline", "realtime", "-c:a", "libopus"]),
        name,
      ],
      { windowsHide: true },
    );
    const imported = await invoke("import_media", { path: name });
    console.log("Loaded", ext, imported.kind, imported.peaks.length);
    assert(imported.peaks.length > 0);
  }
  const { project, revision } = await invoke("load_project");
  assert(project, "New projects must be ready for editing");
  project.assets = [media];
  await invoke("save_project", { project, revision });
  await page.reload();
  await page.locator(".asset3").first().click();
  await pause(1400);
  const state = await invoke("load_project");
  const clip = state.project.tracks[0].clips[0];
  assert(clip);
  console.log(
    "Imported",
    media.kind,
    media.peaks.length,
    "bins",
    clip.duration,
    "frames",
  );
  const preview = page.getByLabel("Program preview");
  await expect
    .poll(async () => Number(await preview.getAttribute("data-presented")))
    .toBeGreaterThan(0);
  const frame = () => preview.evaluate((c) => Number(c.dataset.presented));
  const f0 = await frame(),
    t0 = Date.now();
  await page.keyboard.press("Space");
  await pause(1700);
  await page.keyboard.press("Space");
  const fps = (((await frame()) - f0) * 1000) / (Date.now() - t0);
  console.log("Preview FPS", fps.toFixed(2));
  assert(fps > 1);
  const shots = await invoke("index_shots", {
    id: media.id,
    fps: 30,
    semantic: false,
  });
  assert.equal(shots[0].start, 0);
  assert.equal(shots.at(-1).end, 3 * 254016000000);
  const planned = await invoke("director", {
    project: { ...state.project, shotIndex: { [media.id]: shots } },
    ids: [],
    recipe: "match",
    strength: 1,
    stride: 1,
    half: false,
    prompt: "Smart match-cut ordering",
  });
  assert.ok(planned.project.tracks.length > state.project.tracks.length);
  console.log("PASS local index and match-cut review", shots.length);
  const snapshot = structuredClone(state.project);
  const args = {
    project: snapshot,
    height: 240,
    captions: true,
    normalize: false,
  };
  for (const ext of ["mp4", "webm"]) {
    const dest = join(root, "render." + ext);
    const then = Date.now();
    const render = invoke("export_project", { ...args, path: dest });
    if (ext === "mp4") {
      await pause(100);
      await page.locator(".asset3").first().click();
    }
    await render;
    console.log(ext, "export ms", Date.now() - then);
    const info = JSON.parse(
      execFileSync(
        resolve(".tools/ffprobe.exe"),
        ["-v", "error", "-show_streams", "-show_format", "-of", "json", dest],
        { windowsHide: true },
      ),
    );
    assert.deepEqual(
      info.streams.map((x) => x.codec_name),
      ext === "mp4" ? ["h264", "aac"] : ["vp8", "opus"],
    );
    assert.ok(
      Math.abs(Number(info.format.duration) - clip.duration / 30) < 0.1,
    );
    const decode = execFileSync(
      resolve(".tools/ffmpeg.exe"),
      ["-v", "warning", "-xerror", "-i", dest, "-f", "null", "-"],
      { windowsHide: true },
    );
    assert.equal(decode.length, 0);
  }
  await pause(800);
  assert.equal(
    (await invoke("load_project")).project.tracks[0].clips.length,
    2,
  );
  const canceled = join(root, "canceled.mp4");
  const result = invoke("export_project", {
    ...args,
    height: 1080,
    path: canceled,
  }).catch((e) => String(e));
  await pause(120);
  await invoke("cancel_export");
  assert.match(await result, /canceled/i);
  assert(!existsSync(canceled));
  assert(!existsSync(join(root, "tools/ffmpeg-9.1")));
  console.log(
    "PASS native import, waveform, GPU playback, snapshot, cancel and strict MP4/WebM decode",
  );
}
