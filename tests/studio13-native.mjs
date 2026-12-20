import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { tsImport } from "tsx/esm/api";
export async function check({ root, page, invoke }) {
  const { blank, insert } = await tsImport(
    "../apps/web/src/studio/model.ts",
    import.meta.url,
  );
  const clip = async (name, filter) => {
    const path = join(root, name + ".mp4");
    execFileSync(
      resolve(".tools/ffmpeg.exe"),
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        filter,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-bf",
        "0",
        "-g",
        "30",
        "-pix_fmt",
        "yuv420p",
        path,
      ],
      { windowsHide: true },
    );
    return invoke("import_media", { path });
  };
  const source = await clip(
    "red-blue",
    "testsrc2=s=1920x1080:r=30:d=12,drawbox=0:0:320:240:red:t=fill,drawbox=800:420:320:240:red:t=fill,drawbox=800:420:320:240:blue:t=fill:enable='gte(t,6)'",
  );
  const second = await clip(
    "blue",
    "testsrc2=s=1920x1080:r=30:d=6,drawbox=800:420:320:240:blue:t=fill",
  );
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
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const c = page.getByLabel("Program preview", { exact: true });
  if (process.argv.includes("--library-tools")) {
    const { project, revision } = await invoke("load_project");
    const p = blank();
    p.projectId = project.projectId;
    p.fps = 30;
    p.assets = [source, second];
    const t = p.tracks.find((t) => t.kind === "visual");
    const a = insert(p, source, 0, t.id, { start: 0, end: 3 });
    a.exposure = 0.4;
    const b = insert(p, second, 90, t.id, { start: 0, end: 3 });
    await invoke("save_project", { project: p, revision });
    await page.reload();
    await expect(c).toHaveAttribute("data-frame", "0", { timeout: 15000 });
    const select = (id) => page.locator('[data-clip-id="' + id + '"]').click();
    await select(a.id);
    await btn("Presets panel").click();
    await page.getByLabel("Preset name").fill("Daylight");
    await btn("Save from clip").click();
    const saved = page.locator(".presets13 .item13").first();
    await expect(saved).toContainText("Daylight");
    await select(b.id);
    await saved.click();
    const read = async () =>
      (await invoke("load_project")).project.tracks
        .flatMap((t) => t.clips)
        .find((c) => c.id === b.id);
    await expect
      .poll(async () => (await read()).exposure, { timeout: 6000 })
      .toBe(0.4);
    await btn("Match whole sequence").click();
    await expect
      .poll(async () => (await read()).wheels, { timeout: 12000 })
      .toHaveLength(3);
    await btn("Media panel").click();
    await btn("Index locally").click();
    await expect(btn("Index locally")).toBeEnabled({ timeout: 60000 });
    await expect
      .poll(
        async () =>
          (await invoke("load_project")).project.shotIndex?.[source.id]?.[0]
            ?.histogram,
        { timeout: 6000 },
      )
      .toHaveLength(12);
    const shot = (await invoke("load_project")).project.shotIndex[source.id][0];
    await page.getByLabel("Search media").fill(shot.incoming);
    await expect(page.locator(".moments13 .item13").first()).toBeVisible();
    await page.reload();
    await btn("Presets panel").click();
    await expect(saved).toContainText("Daylight");
    await btn("Remove Daylight").click();
    await expect(saved).toHaveCount(0);
    console.log(
      "PASS preset save, apply, reload and removal, OKLab batch matching, local shot indexing and search",
    );
    return;
  }
  const cases = process.argv.includes("--stack-case")
    ? [process.argv[process.argv.indexOf("--stack-case") + 1]]
    : ["opaque", "pip", "offset"];
  for (const mode of cases) {
    const { project, revision } = await invoke("load_project");
    const p = blank();
    p.projectId = project.projectId;
    p.fps = 30;
    p.aspect = "16:9";
    p.proxyMode = "off";
    p.assets = [source, second];
    p.transitions = [];
    for (const t of p.tracks) t.clips = [];
    const vs = p.tracks.filter((t) => t.kind === "visual");
    if (vs.length === 1) {
      vs.push({ ...vs[0], id: "stack2", name: "V2", clips: [] });
      p.tracks.splice(p.tracks.indexOf(vs[0]) + 1, 0, vs[1]);
    }
    for (let i = 0; i < 2; i++) {
      const a = i && mode !== "offset" ? second : source;
      insert(p, a, 0, vs[i].id);
      const v = vs[i].clips[0];
      Object.assign(v, {
        id: i ? "upper" : "lower",
        duration: 180,
        sourceIn: i && mode === "offset" ? 6 : 0,
        x: 0.5,
        y: 0.5,
        scale: i && mode !== "opaque" ? 0.5 : 1,
        link: undefined,
      });
    }
    for (const t of p.tracks) if (t.kind !== "visual") t.clips = [];
    await invoke("save_project", { project: p, revision });
    await page.reload();
    await page.getByLabel("Viewport zoom").selectOption("100");
    await expect(c).toHaveAttribute("data-frame", "0", { timeout: 15000 });
    for (const [quality, width] of [
      ["1", 1920],
      ["0.5", 960],
      ["0.25", 480],
    ]) {
      await btn("Go to start").click();
      await page.getByLabel("Preview quality").selectOption(quality);
      await expect
        .poll(() => c.evaluate((e) => [e.width, e.dataset.frame]))
        .toEqual([width, "0"]);
      await page.waitForTimeout(450);
      const r = await page.evaluate(async () => {
        const canvas = document.querySelector('[aria-label="Program preview"]'),
          g = canvas.getContext("webgl2"),
          frames = [];
        function pixel(x, y) {
          const b = new Uint8Array(4);
          g.readPixels(
            Math.floor(canvas.width * x),
            Math.floor(canvas.height * y),
            1,
            1,
            g.RGBA,
            g.UNSIGNED_BYTE,
            b,
          );
          return [...b];
        }
        const record = () => {
          const f = +canvas.dataset.frame;
          frames.push({
            f,
            t: performance.now(),
            commits: window.commits,
            center: pixel(0.5, 0.5),
            corner: pixel(0.05, 0.94),
          });
        };
        window.addEventListener("mortar-frame", record);
        document.querySelector('button[aria-label="Play"]').click();
        await new Promise((done) => setTimeout(done, 3850));
        document.querySelector('button[aria-label="Pause"]')?.click();
        window.removeEventListener("mortar-frame", record);
        return frames;
      });
      const first = r.find((x) => x.f >= 15);
      assert(first, "No presented video");
      const range = r.filter(
        (x) => x.t >= first.t && x.t < first.t + 3000 && x.f < first.f + 90,
      );
      const fps = new Set(range.map((x) => x.f)).size / 3;
      const stats = await invoke("preview_metrics");
      const invalid = range.filter(
        ({ center: [red, , blue], corner: [r, , b] }) =>
          blue < red + 55 || (mode !== "opaque" && r < b + 55),
      ).length;
      const maxInterval = Math.max(
        ...range.slice(1).map((e, i) => e.t - range[i].t),
      );
      const commits = range.at(-1).commits - first.commits;
      console.log(
        "Stack",
        JSON.stringify({
          mode,
          width,
          fps,
          commits,
          maxInterval,
          invalid,
          stats,
        }),
      );
      assert.equal(invalid, 0, "blank or incorrectly composited frame");
      assert.equal(commits, 0);
      assert(maxInterval < 150, "Playback stalled");
      assert.equal(stats.size[0], width);
      assert(stats.draws.upper > 0);
      if (mode === "opaque") assert.equal(stats.decodes.lower ?? 0, 0);
      else {
        assert(stats.draws.lower > 0);
        if (width === 1920) assert(stats.parallel > 0);
      }
      assert(
        fps >= (mode === "opaque" ? 30 : width === 1920 ? 26 : 29),
        "Stack playback gate",
      );
    }
  }
  console.log(
    "PASS stacked timeline playback, independent sources and opaque culling",
  );
}
