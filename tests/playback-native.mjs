import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

export async function playback({ page, root, invoke }) {
  const file = join(root, "monitor.mp4");
  execFileSync(
    resolve(".tools/ffmpeg.exe"),
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=1920x1080:r=30:d=10",
      "-pix_fmt",
      "yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-g",
      "8",
      "-bf",
      "0",
      file,
    ],
    { windowsHide: true },
  );
  const asset = await invoke("import_media", { path: file });
  const { project: p, revision } = await invoke("load_project");
  const base = {
    start: 0,
    duration: 300,
    sourceIn: 0,
    speed: 1,
    x: 0.5,
    y: 0.5,
    scale: 1,
    opacity: 1,
    fontSize: 76,
    color: "#ffffff",
    gainDb: 0,
    fadeIn: 0,
    fadeOut: 0,
    markers: [],
    keys: [],
    contrast: 1,
    saturation: 1,
  };
  p.tracks = p.tracks.slice(0, 3);
  p.tracks.forEach((t) => (t.clips = []));
  p.assets = [asset];
  p.transitions = [];
  p.fps = 30;
  p.aspect = "16:9";
  p.proxyMode = "off";
  p.tracks[0].clips.push({
    ...base,
    id: "h264",
    assetId: asset.id,
    name: asset.name,
    exposure: 0.15,
    contrast: 1.05,
  });
  p.tracks[1].clips.push({
    ...base,
    id: "title",
    name: "Title",
    text: "Mortar / 1080",
    y: 0.8,
  });
  await invoke("save_project", { project: p, revision });
  await page.addInitScript(() => {
    window.commits = 0;
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberRoot: () => window.commits++,
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
    };
  });
  await page.reload();
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const canvas = page.getByLabel("Program preview", { exact: true });
  await page.getByLabel("Viewport zoom").selectOption("100");
  await expect(canvas).toHaveAttribute("data-frame", "0", { timeout: 12000 });
  await expect(canvas).toHaveAttribute("data-transport", "nv12");
  const polish = async () =>
    (await import("./polish-native.mjs")).polish({
      page,
      invoke,
      btn,
      canvas,
      p,
    });
  if (process.argv.includes("--polish")) return polish();
  async function jumps() {
    const results = [];
    const region = await page.locator('[data-clip-id="h264"]').boundingBox();
    const ruler = await page.locator(".ticks").boundingBox();
    for (const f of [127, 162, 139, 254, 221, 279]) {
      await page.evaluate(() => {
        const c = document.querySelector('[aria-label="Program preview"]');
        window.seekResult = null;
        document.querySelector(".ticks").addEventListener(
          "pointerdown",
          () => {
            const t = performance.now(),
              old = c.dataset.frame;
            const done = () => {
              if (c.dataset.frame !== old) {
                window.seekResult = {
                  cache: c.dataset.cache,
                  frame: Number(c.dataset.frame),
                  ms: performance.now() - t,
                };
                window.removeEventListener("mortar-frame", done);
              }
            };
            window.addEventListener("mortar-frame", done);
          },
          { once: true, capture: true },
        );
      });
      await page.mouse.click(ruler.x + (region.width * f) / 300, ruler.y + 10);
      await page.waitForFunction(() => window.seekResult !== null, null, {
        timeout: 3000,
      });
      const seek = await page.evaluate(() => window.seekResult);
      assert.ok(
        Math.abs(seek.frame - f) <= 1,
        "Expected " + f + " but received " + seek.frame,
      );
      results.push(seek);
    }

    return results;
  }
  assert.ok(
    (await page.evaluate(() => window.commits)) > 0,
    "React commit counter did not initialize",
  );
  const cold = process.argv.includes("--cold-seeks");
  const all = [];
  for (const [quality, width, height] of [
    ["1", 1920, 1080],
    ["0.5", 960, 540],
    ["0.25", 480, 270],
  ]) {
    await btn("Go to start").click();
    await page.getByLabel("Preview quality").selectOption(quality);
    await expect
      .poll(() => canvas.evaluate((c) => [c.width, c.height, c.dataset.frame]))
      .toEqual([width, height, "0"]);
    await page.waitForTimeout(400);
    if (cold) {
      if (width === 1920) continue;
      const seeks = await jumps();
      assert.ok(
        seeks.every((v) => v.cache === "render"),
        "Expected new monitor renders before playback",
      );
      console.log(
        "Native presentation first-use",
        width,
        JSON.stringify(seeks),
      );
      all.push({ width, seeks });
      continue;
    }
    const trace = await page.evaluate(async () => {
      const c = document.querySelector('[aria-label="Program preview"]');
      const frames = [];
      const log = () =>
        frames.push([
          Number(c.dataset.frame),
          performance.now(),
          window.commits,
        ]);
      window.addEventListener("mortar-frame", log);
      document.querySelector('button[aria-label="Play"]').click();
      await new Promise((r) => setTimeout(r, 3800));
      document.querySelector('button[aria-label="Pause"]')?.click();
      window.removeEventListener("mortar-frame", log);
      return frames;
    });
    // Count distinct displayed frames in the fixed three-second interval after a 0.5 s preroll.
    const start = trace.find((v) => v[0] >= 15);
    assert.ok(start, "no native video playback");
    const run = trace.filter(
      (v) => v[1] >= start[1] && v[0] < start[0] + 90 && v[1] < start[1] + 3000,
    );
    const ids = run.map((v) => v[0]),
      count = new Set(ids).size;
    const sample = {
      width,
      height,
      shared: await canvas.getAttribute("data-shared"),
      count,
      fps: count / 3,
      commits: run.at(-1)[2] - run[0][2],
      first: ids[0],
      last: ids.at(-1),
      maxInterval: Math.max(...run.slice(1).map((v, i) => v[1] - run[i][1])),
      seeks: [],
    };
    await page.waitForTimeout(340);
    sample.seeks = await jumps();
    console.log("Native presentation", JSON.stringify(sample));
    all.push(sample);
  }
  for (const report of all) {
    if (!cold) {
      assert.equal(report.commits, 0);
      assert.ok(report.fps >= 30, "Playback gate failed at " + report.width);
    }
    if (report.width < 1920)
      assert.ok(
        report.seeks.every((s) =>
          cold ? s.ms <= 15 : s.cache === "hit" && s.ms <= 1,
        ),
        "Seek gate failed at " + report.width,
      );
  }
  console.log(
    cold
      ? "PASS indexed source, uncached monitor, reduced-resolution first frame"
      : "PASS 90-frame native monitor and random seek gates",
  );
  if (process.argv.includes("--dialogs")) await polish();
}
