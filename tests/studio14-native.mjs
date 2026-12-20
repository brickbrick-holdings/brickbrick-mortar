import { expect } from "@playwright/test";
import { tsImport } from "tsx/esm/api";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

export async function check({ invoke, root, page, story = false }) {
  const { clip, blank } = await tsImport(
    "../apps/web/src/studio/model.ts",
    import.meta.url,
  );
  const media = async (name, color) => {
    const path = join(root, name + ".mp4");
    execFileSync(
      resolve(".tools/ffmpeg.exe"),
      [
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=" + color + ":size=320x180:rate=30:duration=15",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=15",
        "-c:v",
        "libx264",
        "-g",
        "30",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        path,
      ],
      { windowsHide: true },
    );
    return invoke("import_media", { path });
  };
  const cam = await media("talk", "red"),
    bin = await media("ocean", "blue");
  const p = blank("Draft exercise");
  const previous = await invoke("load_project");
  p.projectId = previous.project.projectId;
  p.assets = [cam, bin];

  const { track } = await tsImport(
    "../apps/web/src/studio/model.ts",
    import.meta.url,
  );
  const { graphic } = await tsImport(
    "../apps/web/src/studio/graphics.ts",
    import.meta.url,
  );
  p.tracks = [
    track("visual"),
    track("visual"),
    track("visual"),
    track("visual"),
    track("audio"),
  ];
  const v = page.getByLabel("Program preview");
  p.fps = 30;
  for (let i = 0; i < 4; i++) {
    const c = clip("Angle " + (i + 1), 0, 360);
    c.assetId = i % 2 ? cam.id : bin.id;
    if (i === 3) {
      c.scale = 0.55;
      c.curves = {
        x: [
          { frame: 0, value: 0.28, mode: "Auto Bezier" },
          { frame: 150, value: 0.73, mode: "Linear" },
        ],
        y: [
          { frame: 0, value: 0.33, mode: "Linear" },
          { frame: 150, value: 0.68, mode: "Linear" },
        ],
      };
    }
    p.tracks[i].clips.push(c);
  }
  const selected = p.tracks[3].clips[0].id;
  const lower = graphic(p, 60, 0);
  graphic(p, 75, 4, true);
  p.transcripts = { [cam.id]: [{ word: "opening", start: 0.35, end: 0.55 }] };
  await invoke("save_project", { revision: previous.revision, project: p });
  await page.reload();
  await expect(v).toHaveAttribute("data-frame", "0", { timeout: 20000 });
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const read = async () => (await invoke("load_project")).project;
  console.log("Loaded studio");
  if (story) {
    const assistant = page.locator(".assistant3");
    await assistant
      .getByLabel("Assistant message")
      .fill("can you color grade the entire project?");
    await button("Send message").click();
    await expect(page.getByLabel("Draft comparison")).toBeVisible({
      timeout: 12000,
    });
    await expect(page.locator(".diff14").first()).toBeAttached();
    const review = button("Review changes");
    if (await review.isVisible()) await review.click();
    await button("Revert").click();
    await expect(page.getByLabel("Draft comparison")).toHaveCount(0);
    assert.equal(
      (await read()).tracks[0].clips[0].contrast,
      p.tracks[0].clips[0].contrast,
    );
    console.log("PASS whole project color grade, on-timeline draft and revert");
    const proposal = await invoke("director", {
      project: p,
      ids: [],
      recipe: "macro.story_cut",
      strength: 1,
      stride: 1,
      half: false,
      prompt: "Build an 8s high energy product montage",
      checkFrames: false,
    });
    assert.equal(
      proposal.project.tracks[0].clips.reduce((sum, c) => sum + c.duration, 0),
      240,
    );
    assert.ok(proposal.project.sequences.length);
    console.log("PASS native story", proposal.summary);
  }
  await expect
    .poll(async () => Number(await v.getAttribute("data-idle-frames")), {
      timeout: 25000,
    })
    .toBeGreaterThan(0);
  console.log("PASS idle coverage");
  await page.locator('[data-clip-id="' + selected + '"]').click();
  await page.getByLabel("On-screen controls").selectOption("Transform");
  const drag = async (name, dx, dy) => {
    const el = page.getByLabel(name, { exact: true });
    await expect(el).toBeVisible();
    const b = await el.boundingBox();
    const x = b.x + b.width / 2,
      y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
  };
  await drag("Waypoint 0", 15, 12);
  await drag("outgoing tangent 0", 5, -16);
  await expect
    .poll(async () => (await read()).tracks[3].clips[0].curves.x[0].mode)
    .toBe("Continuous Bezier");
  assert.notEqual((await read()).tracks[3].clips[0].curves.x[0].value, 0.28);
  console.log("PASS path and tangents");
  await button("Multicam View").click();
  await expect(page.locator(".angles14 video")).toHaveCount(4);
  await page.locator(".angles14 button").first().focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(390);
  for (const key of ["1", "2", "3", "4"]) {
    await page.keyboard.press(key);
    await expect(button("Angle " + key)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.waitForTimeout(260);
  }
  await page.keyboard.press("Space");
  await expect
    .poll(async () => (await read()).tracks[0].clips.length)
    .toBeGreaterThan(1);
  console.log("PASS multicam live cuts");
  await button("Multicam View").click();
  await button("Text panel").click();
  await expect(page.locator(".graphics14 button")).toHaveCount(16);
  await button("Toggle theme").click();
  await button("Toggle theme").click();
  const dir = resolve(".qa", "views14");
  await mkdir(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
    [1920, 1080],
  ]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    for (const theme of ["light", "dark"]) {
      if (
        (await page.evaluate(() => document.documentElement.dataset.theme)) !==
        theme
      )
        await button("Toggle theme").click();
      await page.waitForTimeout(230);
      const stats = await page.evaluate(() => [
        innerWidth,
        innerHeight,
        document.documentElement.scrollWidth,
        document.documentElement.scrollHeight,
      ]);
      assert.deepEqual(stats, [width, height, width, height]);
      await page.screenshot({ path: join(dir, theme + width + ".png") });
    }
  }
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  console.log("PASS coverage and six snapshots", lower.name);
  // Compare a rendered title and an SDF primitive in disjoint bands.
  // Check foreground pixels only so an empty black export cannot pass.
  const fixture = blank();
  fixture.fps = 30;
  graphic(fixture, 0, 0);
  graphic(fixture, 0, 4, true);
  const revision = crypto.randomUUID(),
    width = 640,
    height = 360,
    frame = 21;
  await invoke("sync_preview_project", { project: fixture, revision });
  const rgba = await page.evaluate(
    async (req) =>
      Array.from(
        new Uint8Array(
          await window.__TAURI__.core.invoke("preview_frame", req),
        ),
      ),
    { revision, width, height, frame, rawGrade: false, shuttle: 0 },
  );
  assert.equal(rgba.length, width * height * 4);
  const path = join(root, "title-parity.mp4");
  await invoke("export_project", {
    project: fixture,
    path,
    height,
    captions: true,
    normalize: false,
    portable: true,
  });
  const rgb = execFileSync(
    resolve(".tools/ffmpeg.exe"),
    [
      "-v",
      "error",
      "-i",
      path,
      "-vf",
      "select=eq(n\\,21)",
      "-frames:v",
      "1",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "-",
    ],
    { windowsHide: true },
  );
  assert.equal(rgb.length, width * height * 3);
  for (const [part, top, bottom] of [
    ["vector", 110, 244],
    ["lower third", 244, height],
  ]) {
    let count = 0,
      error = 0;
    for (let i = top * width; i < bottom * width; i++) {
      const a = (rgba[4 * i] + 2 * rgba[4 * i + 1] + rgba[4 * i + 2]) / 4;
      const b = (rgb[3 * i] + 2 * rgb[3 * i + 1] + rgb[3 * i + 2]) / 4;
      if (Math.max(a, b) < 48) continue;
      count++;
      error += Math.abs(a - b);
    }
    console.log("Graphics parity", part, count, error / count);
    assert.ok(
      count > 40 && error / count < 12,
      part + " preview and encoded foreground differ",
    );
  }
}
