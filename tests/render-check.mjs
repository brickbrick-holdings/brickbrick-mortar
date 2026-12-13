import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
export async function checkRender({ root, ff, probe, invoke, page }) {
  const exec = (bin, args) =>
    execFileSync(bin, ["-v", "error", ...args], {
      windowsHide: true,
      maxBuffer: 20_000_000,
    });
  const make = async (color, freq) => {
    const path = join(root, color + ".mp4");
    exec(ff, [
      "-f",
      "lavfi",
      "-i",
      "color=" + color + ":s=160x90:r=30:d=2",
      "-f",
      "lavfi",
      "-i",
      "sine=f=" + freq + ":duration=2:sample_rate=48000",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      "-shortest",
      path,
    ]);
    return invoke("import_media", { path });
  };
  const red = await make("red", 440),
    blue = await make("blue", 880);
  const clip = (id, asset, start) => ({
    id,
    name: id,
    start,
    duration: 60,
    assetId: asset.id,
    text: null,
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
    keys: [],
    markers: [],
    link: null,
    caption: false,
  });
  const v1 = clip("red-v", red, 0),
    v2 = clip("blue-v", blue, 60),
    a1 = {
      ...clip("red-a", red, 0),
      fadeIn: 12,
      keys: [
        { frame: 15, db: -24 },
        { frame: 30, db: 0 },
      ],
    },
    a2 = { ...clip("blue-a", blue, 60), fadeOut: 15 };
  const track = (id, kind, clips) => ({
    id,
    kind,
    clips,
    muted: false,
    solo: false,
    locked: false,
  });
  const overlay = {
    ...clip("overlay", blue, 6),
    duration: 9,
    scale: 0.25,
    x: 0.5,
    y: 0.5,
  };
  const transitions = [
    { id: "xv", left: v1.id, right: v2.id, kind: "fade", duration: 18 },
    { id: "xa", left: a1.id, right: a2.id, kind: "power", duration: 18 },
  ];
  const project = {
    version: 2,
    name: "Render calibration",
    fps: 30,
    aspect: "16:9",
    assets: [red, blue],
    markers: [],
    tracks: [
      track("v1", "visual", [v1, v2]),
      track("v2", "visual", [overlay]),
      track("a1", "audio", [a1, a2]),
    ],
    transitions,
  };
  await page.evaluate(async () => {
    window.renderEvents = [];
    await window.__TAURI__.event.listen("render-progress", (e) =>
      window.renderEvents.push(e.payload),
    );
  });
  const render = async (format, kind) => {
    const path = join(root, kind + "." + format);
    transitions[0].kind = kind;
    await invoke("export_project", {
      project,
      path,
      height: 240,
      captions: true,
      normalize: false,
    });
    const meta = JSON.parse(
      exec(probe, ["-show_format", "-show_streams", "-of", "json", path]),
    );
    assert.ok(Math.abs(+meta.format.duration - 4) < 0.06);
    assert.equal(
      meta.streams.find((s) => s.codec_type === "video").codec_name,
      format === "mp4" ? "h264" : "vp9",
    );
    return path;
  };
  const pixel = (file, t, x = 210, y = 118) => [
    ...exec(ff, [
      "-ss",
      String(t),
      "-i",
      file,
      "-an",
      "-frames:v",
      "1",
      "-vf",
      "crop=2:2:" + x + ":" + y + ",scale=1:1,format=rgb24",
      "-f",
      "rawvideo",
      "pipe:1",
    ]).slice(0, 3),
  ];
  const rms = (file, t) => {
    const b = exec(ff, [
      "-ss",
      String(t),
      "-t",
      "0.04",
      "-i",
      file,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "48000",
      "-f",
      "f32le",
      "pipe:1",
    ]);
    let sum = 0;
    for (let i = 0; i < b.length; i += 4) sum += b.readFloatLE(i) ** 2;
    return Math.sqrt(sum / (b.length / 4));
  };
  const path = await render("mp4", "fade");
  const before = pixel(path, 0.7),
    during = pixel(path, 2),
    after = pixel(path, 3),
    top = pixel(path, 0.3),
    corner = pixel(path, 0.3, 2, 2);
  assert.ok(before[0] > 200 && after[2] > 200);
  assert.ok(during[0] > 65 && during[2] > 65, "mixed dissolve pixel " + during);
  assert.ok(
    top[2] > 190 && corner[0] > 200,
    "upper V2 overlay and V1 background " + top + " " + corner,
  );
  const volumes = [0.005, 0.51, 1.1, 2, 3.96].map((t) => rms(path, t));
  assert.ok(
    volumes[0] < volumes[1] * 0.4 &&
      volumes[1] < volumes[2] * 0.13 &&
      volumes[4] < volumes[2] * 0.2 &&
      volumes[3] > volumes[2] * 0.45,
    "decoded envelope " + volumes,
  );
  console.log(
    "PASS H.264 transition pixels / V2 compositing / PCM fades, keyframes and constant power",
    during,
    volumes,
  );
  const large = join(root, "square-test.mp4");
  const short = {
    ...project,
    aspect: "1:1",
    transitions: [],
    tracks: [
      track("v1", "visual", [{ ...v1, duration: 3 }]),
      track("a1", "audio", []),
    ],
  };
  await invoke("export_project", {
    project: short,
    path: large,
    height: 2160,
    captions: false,
    normalize: true,
  });
  const largeMeta = JSON.parse(
    exec(probe, [
      "-select_streams",
      "v",
      "-show_streams",
      "-of",
      "json",
      large,
    ]),
  );
  assert.equal(largeMeta.streams[0].width, 2160);
  assert.equal(largeMeta.streams[0].height, 2160);
  for (const kind of ["fadeblack", "wipeleft", "slideleft"]) {
    const file = await render(kind === "slideleft" ? "webm" : "mp4", kind);
    if (kind === "fadeblack") assert.ok(Math.max(...pixel(file, 2)) < 35);
    else {
      const l = pixel(file, 2, 20, 100),
        r = pixel(file, 2, 395, 100);
      assert.ok(l[0] > 155 && r[2] > 155, kind + " seam " + l + " / " + r);
    }
  }
  assert.ok((await page.evaluate(() => window.renderEvents)).includes(1));
  await import("./render-upgrades.mjs").then((m) =>
    m.checkUpgrades({
      exec,
      root,
      ff,
      probe,
      invoke,
      clip,
      track,
      pixel,
      page,
    }),
  );
  const edited = await invoke("load_project");
  transitions[0].kind = "fade";
  await invoke("save_project", { revision: edited.revision, project });
  await page.reload();
  await expect(page.getByLabel("Project title")).toHaveText(
    "Render calibration",
  );
  const lane = page.locator('[data-lane="v1"]');
  const seek = async (frame) => {
    const bounds = await page.locator(".ticks").boundingBox(),
      ppf = Number(await lane.getAttribute("data-ppf"));
    await page.mouse.click(bounds.x + frame * ppf, bounds.y + 7);
  };
  const preview = () =>
    page
      .locator(".viewport canvas")
      .evaluate((c) =>
        Array.from(
          c.getContext("2d").getImageData(c.width / 2, c.height / 2, 1, 1).data,
        ).slice(0, 3),
      );
  await seek(60);
  await expect
    .poll(async () => {
      const rgb = await preview();
      return Math.max(
        Math.abs(rgb[0] - during[0]),
        Math.abs(rgb[2] - during[2]),
      );
    })
    .toBeLessThan(12);
  await seek(9);
  await expect.poll(async () => (await preview())[2]).toBeGreaterThan(200);
  await seek(21);
  await expect.poll(async () => (await preview())[0]).toBeGreaterThan(200);
  await invoke("save_project", {
    revision: (await invoke("load_project")).revision,
    project: edited.project,
  });
  await page.reload();
  await expect(page.getByLabel("Project title")).toHaveText(
    edited.project.name,
  );
  console.log(
    "PASS persisted project reopen, seam preview/export parity, and V2 canvas order",
  );
  console.log(
    "PASS dip, wipe, slide, WebM/VP9 and native render progress events",
  );
}
