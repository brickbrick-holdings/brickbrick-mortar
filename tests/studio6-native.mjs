import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { expect } from "@playwright/test";
export async function check({ root, ff, probe, invoke, page, pid }) {
  const run = (bin, args) =>
    execFileSync(bin, args, { windowsHide: true, maxBuffer: 16 << 20 });
  const ffRun = (args) =>
    run(ff, ["-hide_banner", "-nostdin", "-v", "error", ...args]);
  const openFile = (path) =>
    run("powershell.exe", [
      "-NoProfile",
      "-File",
      resolve("tests/save-dialog.ps1"),
      "-OwnerProcess",
      String(pid),
      "-Destination",
      path,
    ]);
  const { project: example } = await invoke("load_project");
  const asset = example.assets.find((a) => a.kind === "video");
  const scrub = await invoke("prepare_scrub", { id: asset.id });
  const frames = JSON.parse(
    run(probe, [
      "-v",
      "error",
      "-select_streams",
      "v",
      "-show_entries",
      "frame=key_frame",
      "-of",
      "json",
      scrub,
    ]),
  ).frames;
  let gap = 0;
  for (const f of frames) {
    gap = f.key_frame ? 0 : gap + 1;
    assert.ok(gap < 4);
  }
  assert.ok(frames.length > 8);
  console.log("PASS cached low-GOP preview proxy");
  const split = page.getByRole("separator", { name: "Resize timeline" }),
    bounds = await split.boundingBox();
  await page.mouse.move(bounds.x + bounds.width * 0.5, bounds.y + 3);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.5, bounds.y - 55, {
    steps: 6,
  });
  await page.mouse.up();
  await expect
    .poll(async () => (await split.boundingBox()).y)
    .toBeLessThan(bounds.y - 40);
  const currentHeight = await page.evaluate(() =>
    localStorage.getItem("mortar-timeline-height"),
  );
  await page.reload();
  await page.locator(".nle-lane").first().waitFor();
  assert.equal(
    await page.evaluate(() => localStorage.getItem("mortar-timeline-height")),
    currentHeight,
  );
  const themes = ["dark", "light"];
  const changeTheme = async (theme) => {
    if ((await page.locator("html").getAttribute("data-theme")) !== theme)
      await page.getByLabel("Toggle theme").click();
  };
  const title = page.locator(".nle-clip.titleclip").first();
  for (const theme of themes) {
    await changeTheme(theme);
    await title.click();
    await page.getByLabel("Choose font").click();
    await page.getByLabel("Search fonts").fill("Anton");
    await expect(page.locator(".font-results button").first()).toContainText(
      "Anton",
    );
    await page.screenshot({ path: join(root, theme + "-fonts.png") });
    await page.getByLabel("Choose font").click();
    const scroll = page.locator(".nle-scroll");
    await scroll.evaluate((el) => (el.scrollTop = 0));
    const lane = page.locator(".nle-lane").first(),
      rect = await lane.boundingBox(),
      c = await title.boundingBox();
    const startX = c.x + c.width + 15,
      startY = c.y + c.height * 0.5;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(
      c.x + 5,
      Math.min(
        rect.y + 180,
        (await scroll.boundingBox()).y +
          (await scroll.boundingBox()).height -
          8,
      ),
      { steps: 12 },
    );
    await expect(page.locator(".selection-marquee")).toBeVisible();
    await page.screenshot({ path: join(root, theme + "-timeline.png") });
    await page.mouse.up();
    assert.ok((await page.locator(".nle-clip.selected").count()) > 0);
  }
  await title.click();
  await page.getByLabel("Choose font").click();
  const require = createRequire(resolve("apps/web/package.json"));
  const woff =
    require.resolve("@fontsource/inter/files/inter-latin-700-normal.woff2");
  await page.getByRole("button", { name: "+ Import Font" }).click();
  openFile(woff);
  await expect
    .poll(async () =>
      (await invoke("font_catalog")).some((f) => f.group === "Imported"),
    )
    .toBe(true);
  const faces = await invoke("font_catalog"),
    sys = faces.find(
      (f) => f.group === "System" && f.family === "Arial" && f.weight === 400,
    ),
    custom = faces.find((f) => f.group === "Imported");
  assert.ok(
    sys &&
      custom &&
      new Set(faces.filter((f) => f.group === "Built-in").map((f) => f.family))
        .size === 16,
  );
  const c0 = example.tracks.flatMap((t) => t.clips).find((c) => c.text);
  const clip = (id, start, duration) => ({
    ...c0,
    id,
    name: id,
    text: null,
    assetId: null,
    link: null,
    start,
    duration,
    x: 0.5,
    y: 0.5,
    opacity: 1,
    scale: 1,
    sourceIn: 0,
    markers: [],
    motion: [],
    keys: [],
  });
  const track = (id, kind, clips) => ({
    id,
    kind,
    clips,
    locked: false,
    solo: false,
    muted: false,
  });
  const scene = (tracks, assets = [], transitions = []) => ({
    ...example,
    projectId: "release-qa",
    name: "Release checks",
    tracks,
    assets,
    transitions,
    markers: [],
    aspect: "16:9",
    fps: 30,
  });
  const render = async (name, project) => {
    const path = join(root, name + ".mp4");
    await invoke("export_project", {
      project,
      path,
      height: 240,
      captions: true,
      normalize: false,
    });
    return path;
  };
  const rgb = (file, sec) =>
    ffRun([
      "-ss",
      String(sec),
      "-i",
      file,
      "-frames:v",
      "1",
      "-an",
      "-vf",
      "scale=96:54,format=rgb24",
      "-f",
      "rawvideo",
      "pipe:1",
    ]);
  const avg = (b) =>
    Array.from({ length: 3 }, (_, i) => {
      let n = 0;
      for (let j = i; j < b.length; j += 3) n += b[j];
      return n / (b.length / 3);
    });
  let prior = "";
  for (const face of [sys, custom]) {
    const doc = scene([
      track("video", "visual", [
        {
          ...clip("label", 0, 8),
          text: "MORTAR",
          fontSize: 160,
          fontId: face.id,
        },
      ]),
      track("audio", "audio", []),
    ]);
    const frame = rgb(await render("font-" + face.group, doc), 0.1);
    assert.ok(Math.max(...frame) > 150);
    const hash = createHash("sha256").update(frame).digest("hex");
    assert.notEqual(hash, prior);
    prior = hash;
  }
  console.log(
    "PASS real system font and imported WOFF2 exported with distinct glyphs",
  );
  async function media(color, hz) {
    const file = join(root, color + ".mp4");
    ffRun([
      "-f",
      "lavfi",
      "-i",
      "color=" + color + ":s=160x90:r=30:d=1",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=" + hz + ":duration=1:sample_rate=48000",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      "-shortest",
      file,
    ]);
    return invoke("import_media", { path: file });
  }
  const a = await media("red", 440),
    b = await media("blue", 880),
    v1 = { ...clip("one", 0, 20), assetId: a.id },
    v2 = { ...clip("two", 20, 20), assetId: b.id },
    sound = { ...v1, id: "tone", fadeIn: 18 };
  const transitionKinds =
    "fade fadeblack fadewhite hblur flash slideleft slideright slideup pushleft whip wipeleft wiperight diagonal circleopen circleclose zoomin zoomout".split(
      " ",
    );
  for (const kind of transitionKinds) {
    const cut = { id: "cut", left: "one", right: "two", kind, duration: 12 };
    const doc = scene(
      [track("video", "visual", [v1, v2]), track("audio", "audio", [])],
      [a, b],
      [cut],
    );
    const output = await render("cut-" + kind, doc);
    const x = avg(rgb(output, 0.1)),
      y = avg(rgb(output, 1.1));
    assert.ok(x[0] > 180 && y[2] > 180, kind);
    const mid = avg(rgb(output, 20 / 30));
    assert.ok(mid.every(Number.isFinite), kind);
  }
  console.log(
    "PASS exported and decoded",
    transitionKinds.length,
    "video transitions",
  );
  const samples = [];
  for (const shape of ["exponential", "linear", "logarithmic"]) {
    const path = await render(
      "audio-" + shape,
      scene(
        [
          track("video", "visual", [v1]),
          track("audio", "audio", [{ ...sound, fadeCurve: shape }]),
        ],
        [a],
      ),
    );
    const bytes = ffRun([
      "-ss",
      ".27".replace(".", "0."),
      "-i",
      path,
      "-t",
      "0.04",
      "-vn",
      "-ac",
      "1",
      "-f",
      "f32le",
      "pipe:1",
    ]);
    let power = 0;
    for (let j = 0; j < bytes.length; j += 4)
      power += bytes.readFloatLE(j) ** 2;
    samples.push(Math.sqrt(power / (bytes.length / 4)));
  }
  assert.ok(samples[0] < samples[1] * 0.75 && samples[1] < samples[2] * 0.85);
  console.log(
    "PASS decoded exponential, linear and logarithmic fade envelopes",
  );
  const audioDoc = scene(
    [
      track("video", "visual", [v1, v2]),
      track("audio", "audio", [
        { ...v1, id: "a1" },
        { ...v2, id: "a2" },
      ]),
    ],
    [a, b],
    [
      {
        id: "acut",
        left: "a1",
        right: "a2",
        kind: "exponential",
        duration: 12,
      },
    ],
  );
  await render("audio-seam", audioDoc);
  const lutFile = join(root, "red-to-green.cube");
  await writeFile(
    lutFile,
    "LUT_3D_SIZE 2\n0 0 0\n0 1 0\n1 0 0\n1 1 0\n0 0 1\n0 1 1\n1 0 1\n1 1 1\n",
  );
  await page.locator(".nle-clip.picture").first().click();
  await page.getByRole("button", { name: "Color", exact: true }).click();
  await page.getByRole("button", { name: "Import .cube LUT" }).click();
  openFile(lutFile);
  await expect
    .poll(() => page.getByLabel("Film look").inputValue())
    .toMatch(/^[a-f0-9]{64}$/);
  const look = await page.getByLabel("Film look").inputValue();
  const adjustment = {
    ...clip("grade", 6, 8),
    adjustment: true,
    look,
    intensity: 1,
  };
  const gradeDoc = scene(
    [
      track("video", "visual", [v1]),
      track("grade-track", "visual", [adjustment]),
      track("audio", "audio", []),
    ],
    [a],
  );
  const graded = await render("adjustment", gradeDoc);
  const before = avg(rgb(graded, 0.06)),
    adjusted = avg(rgb(graded, 0.28)),
    after = avg(rgb(graded, 0.55));
  assert.ok(
    before[0] > 180 && adjusted[1] > 180 && adjusted[0] < 40 && after[0] > 180,
    JSON.stringify([before, adjusted, after]),
  );
  await page.waitForTimeout(450);
  const persisted = await invoke("load_project");
  await invoke("save_project", {
    revision: persisted.revision,
    project: gradeDoc,
  });
  await page.reload();
  await page.locator(".ticks").waitFor();
  await page
    .locator(".ticks")
    .focus()
    .catch(() => {});
  await page.keyboard.press("Shift+ArrowRight");
  await expect
    .poll(
      () =>
        page
          .getByLabel("Program preview")
          .evaluate((el) =>
            Array.from(
              el
                .getContext("2d")
                .getImageData(el.width >> 1, el.height >> 1, 1, 1).data,
            ).slice(0, 3),
          ),
      { timeout: 18000 },
    )
    .toEqual(expect.arrayContaining([expect.any(Number)]));
  await expect
    .poll(
      () =>
        page
          .getByLabel("Program preview")
          .evaluate(
            (el) =>
              el
                .getContext("2d")
                .getImageData(el.width >> 1, el.height >> 1, 1, 1).data[1],
          ),
      { timeout: 18000 },
    )
    .toBeGreaterThan(180);
  console.log(
    "PASS imported .cube on adjustment layer in live preview and time-limited export",
  );
}
