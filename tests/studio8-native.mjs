import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
export async function check({ root, invoke, page }) {
  assert.equal(await invoke("legacy_media"), false);
  if (process.argv.includes("--shots")) {
    const path = join(root, "shots.mp4");
    execFileSync(
      resolve(".tools/ffmpeg.exe"),
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=black:s=640x360:r=30:d=4,drawbox=color=white:t=fill:enable='between(t,1,1.99)+gte(t,3)'",
        "-f",
        "lavfi",
        "-i",
        "sine=duration=4:sample_rate=48000",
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
    const asset = await invoke("import_media", { path });
    const { project, revision } = await invoke("load_project");
    project.assets = [asset];
    await invoke("save_project", { project, revision });
    await page.reload();
    await page.locator(".asset3").first().click();
    await pause(1400);
    const state = await invoke("load_project");
    const shots = await invoke("index_shots", {
      id: asset.id,
      fps: 30,
      semantic: false,
    });
    console.log(
      "Cut grid (seconds)",
      shots.map((s) => [s.start / 254016000000, s.end / 254016000000]),
    );
    assert.deepEqual(
      shots.map((s) => [s.start, s.end]),
      [0, 1, 2, 3].map((sec) => [sec * 254016000000, (sec + 1) * 254016000000]),
    );
    // Pre-tag the fixture so this cache test never sends footage to a provider.
    const tags = shots.map((s, i) => ({
      ...s,
      subject: "test",
      action: "cut",
      framing: i === 1 ? "wide" : "close-up",
      lighting: "test",
      motion_direction: "static",
      quality_score: 0.85,
    }));
    const p = state.project;
    p.shotIndex = { [asset.id]: tags };
    p.markers = [
      { id: "chorus", label: "Chorus", frame: 15, color: "#cc5522" },
    ];
    const song = p.tracks.find((t) => t.kind === "audio" && t.clips.length)
      .clips[0];
    song.beats = [0, 15, 30, 45, 60, 75, 90, 105];
    await invoke("save_project", { project: p, revision: state.revision });
    const loaded = (await invoke("load_project")).project;
    const restored = await invoke("index_shots", {
      id: asset.id,
      fps: 30,
      semantic: true,
      existing: loaded.shotIndex[asset.id],
    });
    assert.deepEqual(restored, tags);
    const result = await invoke("director", {
      project: loaded,
      ids: [],
      recipe: "assemble",
      strength: 0.6,
      stride: 1,
      half: false,
      prompt:
        "Find every close-up, cut on the chorus beats, ramp into each drop and grade moody",
    });
    const cuts = result.project.tracks.find((t) =>
      t.id.startsWith("assembly_"),
    ).clips;
    console.log(
      "cached tags and beat fixture",
      result.summary,
      result.passes,
      cuts.map((c) => [
        c.sourceIn,
        c.start,
        c.duration,
        c.look,
        c.curves?.speed?.length,
      ]),
    );
    assert.deepEqual(
      cuts.map((c) => c.start),
      [15, 30, 45],
    );
    assert(
      cuts.every(
        (c) =>
          c.curves.speed.length === 3 &&
          c.look === "cool" &&
          c.duration === 15 &&
          c.sourceIn !== 1,
      ),
    );
    assert.equal(result.project.transitions.length, 2);
    assert.equal(
      (await invoke("load_project")).project.tracks.length,
      loaded.tracks.length,
    );
    console.log(
      "PASS saved semantic cache, close-up filtering, chorus assembly, ramps, grade and review isolation",
    );

    return;
  }
  if (process.argv.includes("--uhd")) {
    // Let pool threads retire after preview, then require a fresh export
    // immediately after WebM. A completed file alone can hide a stuck lock.
    for (const height of [1080, 2160]) {
      const width = (height * 16) / 9,
        path = join(root, "test-" + height + ".mp4");
      execFileSync(
        resolve(".tools/ffmpeg.exe"),
        [
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "testsrc2=size=" + width + "x" + height + ":rate=30:duration=0.6",
          "-f",
          "lavfi",
          "-i",
          "sine=duration=0.6:sample_rate=48000",
          "-ac",
          "2",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          path,
        ],
        { windowsHide: true },
      );
      const asset = await invoke("import_media", { path });
      const { project, revision } = await invoke("load_project");
      for (const track of project.tracks) track.clips = [];
      project.assets = [asset];
      await invoke("save_project", { project, revision });
      await page.reload();
      await page.locator(".asset3").first().click();
      await pause(1500);
      const current = (await invoke("load_project")).project;
      assert.equal(current.tracks[0].clips.length, 1);
      await pause(11000);
      for (const mode of ["mp4", "portable", "webm", "mp4"]) {
        const dest = join(
          root,
          mode +
            height +
            "-" +
            Date.now() +
            (mode === "webm" ? ".webm" : ".mp4"),
        );
        const before = Date.now();
        let timeout;
        try {
          await Promise.race([
            invoke("export_project", {
              project: current,
              height,
              normalize: false,
              captions: true,
              path: dest,
              portable: mode === "portable",
            }),
            new Promise((_, reject) => {
              timeout = setTimeout(
                () =>
                  reject(
                    Error("Export failed to release: " + mode + " " + height),
                  ),
                60000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
        const elapsed = Date.now() - before;
        const info = JSON.parse(
          execFileSync(
            resolve(".tools/ffprobe.exe"),
            ["-v", "error", "-show_streams", "-of", "json", dest],
            { windowsHide: true },
          ),
        ).streams;
        console.log(
          mode,
          info[0].width,
          info[0].height,
          info.map((s) => s.codec_name),
          elapsed,
          "ms",
          (await stat(dest)).size,
          "bytes",
        );
        assert.equal(info[0].height, height);
        assert.equal(info[0].width, width);
        assert.deepEqual(
          info.map((x) => x.codec_name),
          mode === "webm" ? ["vp8", "opus"] : ["h264", "aac"],
        );
        execFileSync(
          resolve(".tools/ffmpeg.exe"),
          ["-v", "warning", "-xerror", "-i", dest, "-f", "null", "-"],
          { windowsHide: true },
        );
        console.log("PASS", height, mode, "strict decode");
      }
    }

    return;
  }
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
  for (const name of ["mp4", "portable", "webm"]) {
    const ext = name === "portable" ? "mp4" : name;
    const dest = join(root, name + "." + ext);
    const then = Date.now();
    const render = invoke("export_project", {
      ...args,
      path: dest,
      portable: name === "portable",
    });
    if (name === "mp4") {
      await pause(100);
      await page.locator(".asset3").first().click();
    }
    await render;
    console.log(name, "export ms", Date.now() - then);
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
  await page.locator(".asset3").first().dblclick();
  await expect(page.getByLabel("Source position")).toBeVisible();
  await page.keyboard.press("i");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Program preview")).toBeVisible();
  await page.locator(".nle-clip").first().click();
  await page
    .getByRole("button", { name: "Video", exact: true })
    .first()
    .click();
  await page.locator(".graph8 summary").first().click();
  await page.getByRole("button", { name: "Add key", exact: true }).click();
  await page.getByLabel("Interpolation").selectOption("Continuous Bezier");
  await expect(
    page.getByRole("button", { name: "Remove key", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Color", exact: true })
    .first()
    .click();
  await expect(page.locator(".wheel8")).toHaveCount(3);
  await page
    .locator(".wheel8")
    .first()
    .click({ position: { x: 14, y: 14 } });
  await pause(900);
  const modified = (await invoke("load_project")).project;
  assert.equal(modified.tracks[0].clips.length, 2);
  assert(
    modified.tracks[0].clips.some((c) => c.wheels && c.curves?.scale?.length),
  );
  const line = page.getByLabel("Green cached, yellow real time, red effect");
  const greens = () =>
    line.evaluate((el) => {
      const data = el.getContext("2d").getImageData(0, 0, el.width, 1).data;
      let n = 0;
      for (let i = 0; i < data.length; i += 4)
        if (data[i + 1] > data[i] && data[i + 1] > data[i + 2]) n++;
      return n;
    });
  const cold = await greens();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await pause(400);
  console.log("Cache green pixels before/after undo", cold, await greens());
  assert((await greens()) > cold);
  console.log("PASS source, curves, wheels and cached undo");
  if(process.argv.includes("--studio9"))await import("./studio9-native.mjs").then(m=>m.check({page,invoke,root}));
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
