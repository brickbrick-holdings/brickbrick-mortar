import assert from "node:assert/strict";
import { expect } from "@playwright/test";

export async function polish({ page, invoke, btn, canvas, p }) {
  const press = async (key) => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press(key);
  };
  const next = () => page.waitForTimeout(450);
  const state = async () =>
    (await invoke("load_project")).project.tracks[0].clips[0];
  const setup = async () => {
    await btn("Go to start").click();
    await page.getByLabel("Viewport zoom").selectOption("100");
    await page.getByLabel("Preview quality").selectOption("0.5");
    await expect
      .poll(() => canvas.evaluate((c) => [c.width, c.height, c.dataset.frame]))
      .toEqual([960, 540, "0"]);
    await next();
  };
  const pixels = () =>
    canvas.evaluate((c) => {
      const w = c.width,
        h = c.height,
        gl = c.getContext("webgl2"),
        bytes = new Uint8Array(w * h * 4);
      if (gl) gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      else bytes.set(c.getContext("2d").getImageData(0, 0, w, h).data);
      const out = [];
      for (let y = 2; y < h; y += 7)
        for (let x = 3; x < w; x += 9) {
          const i = ((gl ? h - y - 1 : y) * w + x) * 4;
          out.push(bytes[i], bytes[i + 1], bytes[i + 2]);
        }
      return out;
    });
  const diff = (a, b) =>
    a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
  await setup();
  const gpu = await pixels();
  assert.ok(Math.max(...gpu) > 180);
  await btn("A/B").click();
  await next();
  const split = await pixels();
  assert.ok(diff(split, gpu) > 0.5);
  await btn("A/B").click();
  await next();
  await press("Shift+d");
  await expect(btn("Bypass")).toHaveAttribute("aria-pressed", "true");
  await next();
  const raw = await pixels();
  assert.ok(diff(raw, gpu) > diff(split, gpu));
  await press("Shift+d");
  await expect(btn("Bypass")).toHaveAttribute("aria-pressed", "false");
  for (const [k, name] of [
    ["c", "Razor"],
    ["b", "Roll"],
    ["y", "Slip"],
    ["u", "Slide"],
    ["r", "Rate stretch"],
    ["v", "Selection"],
  ]) {
    await press(k);
    await expect(btn(name + " tool")).toHaveAttribute("aria-pressed", "true", {
      timeout: 2000,
    });
  }
  await press("i");
  await press("l");
  await expect(btn("Pause")).toBeVisible();
  await expect
    .poll(() => canvas.evaluate((c) => Number(c.dataset.frame)))
    .toBeGreaterThan(12);
  await press("k");
  await expect(btn("Play")).toBeVisible();
  await next();
  await press("o");
  await expect(page.locator(".range10")).toHaveText(["I", "O"]);
  const before = Number(await canvas.getAttribute("data-frame"));
  await press("j");
  await expect
    .poll(() => canvas.evaluate((c) => Number(c.dataset.frame)))
    .toBeLessThan(before);
  await press("k");
  await expect(btn("Play")).toBeVisible();
  await btn("Go to start").click();
  const clip = page.locator('[data-clip-id="h264"]');
  await page.locator('input[type="range"][max="64"]').press("ArrowRight");
  await next();
  const initial = (await clip.boundingBox()).width;
  await press("Shift+z");
  await next();
  assert.ok(Math.abs(initial - (await clip.boundingBox()).width) > 1);
  console.log(
    "PASS V C B Y U R I O J K L Shift+D Shift+Z, wipe and bypass pixels",
  );
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (
        type === "webgl2" &&
        this.getAttribute("aria-label") === "Program preview"
      )
        return null;
      return get.call(this, type, ...args);
    };
  });
  await page.reload();
  await setup();
  await expect(canvas).toHaveAttribute("data-transport", "rgba");
  const fallback = await pixels();
  await btn("A/B").click();
  await next();
  const fallbackSplit = await pixels();
  await btn("A/B").click();
  await next();
  console.log(
    "Program RGB mean absolute error",
    diff(gpu, fallback),
    diff(split, fallbackSplit),
  );
  assert.ok(diff(gpu, fallback) < 4 && diff(split, fallbackSplit) < 4);
  await clip.click();
  if (!(await btn("Video").isVisible())) await btn("Clip panel").click();
  await btn("Video").click();
  await btn("Gaussian blur keyframe").click();
  await page.locator(".matte9 summary").click();
  await page.locator(".matte9 select").nth(1).selectOption("1");
  for (const name of [
    "mask x",
    "mask y",
    "mask width",
    "mask height",
    "Feather",
  ])
    await btn(name + " keyframe").click();
  await btn("Color").click();
  for (const name of ["Shadows", "Midtones", "Highlights"])
    await btn(name + " lightness keyframe").click();
  await next();
  const keys = (await state()).curves;
  for (const name of [
    "maskX",
    "maskY",
    "maskWidth",
    "maskHeight",
    "feather",
    "blur",
    "liftY",
    "gammaY",
    "gainY",
  ])
    assert.equal(keys[name]?.length, 1, name);
  console.log("PASS nine saved keyframe diamonds");
  const snapshot = await invoke("load_project");
  const curve = (a, b) => [
    { frame: 0, value: a, mode: "Linear" },
    { frame: 60, value: b, mode: "Linear" },
  ];
  const model = structuredClone(p),
    c = model.tracks[0].clips[0];
  c.curves = {
    scale: curve(0.9, 1.2).map((x) => ({ ...x, mode: "Continuous Bezier" })),
  };
  await invoke("save_project", { project: model, revision: snapshot.revision });
  await page.reload();
  await setup();
  await clip.click();
  if (!(await btn("Video").isVisible())) await btn("Clip panel").click();
  await btn("Video").click();
  await page.locator(".graph8 summary").click();
  const svg = page.locator(".graph8 svg");
  await svg.scrollIntoViewIfNeeded();
  const drag = async (el, dx, dy) => {
    const b = await el.boundingBox(),
      x = b.x + b.width / 2,
      y = b.y + b.height / 2;
    const old = await svg.screenshot();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
    await next();
    assert.ok(!old.equals(await svg.screenshot()));
  };
  await drag(svg.locator("circle:not([fill='#71abcf'])").last(), 22, 11);
  const moved = (await state()).curves.scale[1];
  assert.ok(moved.frame > 60 && moved.value < 1.2);
  await drag(svg.locator("circle[fill='#71abcf']").first(), 8, -12);
  const tangent = (await state()).curves.scale[0].outgoing;
  assert.ok(tangent[0] > 1 / 3 && tangent[1] > 0.005);
  await press("Control+z");
  await next();
  assert.ok(!(await state()).curves.scale[0].outgoing);
  await press("Control+y");
  await next();
  assert.deepEqual((await state()).curves.scale[0].outgoing, tangent);
  console.log(
    "PASS graph knot and tangent drag pixels, persisted timing, value and Ctrl+Y",
  );
  model.tracks[1].clips = [];
  c.matte = {
    shape: 1,
    invert: false,
    feather: 0,
    blend: 0,
    x: 0.5,
    y: 0.5,
    width: 0.38,
    height: 0.9,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
  };
  c.curves = {
    maskX: curve(0.25, 0.75),
    maskWidth: curve(0.35, 0.42),
    feather: curve(0, 0.45),
  };
  const render = async (frame) => {
    const revision = crypto.randomUUID();
    await invoke("sync_preview_project", { project: model, revision });
    return page.evaluate(
      async ({ revision, frame }) => {
        const data = new Uint8Array(
          await window.__TAURI__.core.invoke("preview_frame", {
            revision,
            frame,
            width: 320,
            height: 180,
            rawGrade: false,
            shuttle: 0,
          }),
        );
        let sum = 0,
          center = 0;
        for (let i = 0; i < data.length; i += 4) {
          const y = data[i] + data[i + 1] + data[i + 2];
          sum += y;
          center += y * ((i / 4) % 320);
        }
        return { center: center / sum / 320, sum };
      },
      { revision, frame },
    );
  };
  const stats = [];
  for (const f of [0, 30, 60]) stats.push(await render(f));
  console.log("Mask frame metrics", stats);
  for (let i = 0; i < 3; i++)
    assert.ok(Math.abs(stats[i].center - (i + 1) / 4) < 0.085);
  c.curves.feather = curve(0, 0);
  const hard = await render(60);
  assert.ok(Math.abs(hard.sum - stats[2].sum) > hard.sum * 0.01);
  for (const [axis, value] of [
    ["maskX", 1.5],
    ["feather", -1],
    ["gainY", 1.1],
    ["blur", 101],
  ]) {
    const bad = structuredClone(model);
    bad.tracks[0].clips[0].curves[axis] = curve(0, value);
    await assert.rejects(() =>
      invoke("sync_preview_project", { project: bad, revision: "invalid" }),
    );
  }
  console.log(
    "PASS animated mask position, width and feather pixels and invalid key rejection",
  );
}
