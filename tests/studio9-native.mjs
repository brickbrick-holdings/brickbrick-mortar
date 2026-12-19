import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { join } from "node:path";
export async function check({ page, invoke, root }) {
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const wait = (ms) => page.waitForTimeout(ms);
  const session = await page.context().newCDPSession(page);
  const size = async (width, height) =>
    session.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  await page.evaluate(() => document.activeElement?.blur());
  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
    [1920, 1080],
  ]) {
    await size(width, height);
    for (let i = 0; i < 2; i++) {
      await wait(180);
      const info = await page.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        width: innerWidth,
        height: innerHeight,
        overflow: [
          document.documentElement.scrollHeight - innerHeight,
          document.body.scrollHeight - innerHeight,
          document.querySelector("#root").scrollHeight - innerHeight,
        ],
      }));
      assert.equal(info.width, width);
      assert.deepEqual(info.overflow, [0, 0, 0]);
      await page.mouse.wheel(0, 500);
      assert.equal(await page.evaluate(() => scrollY), 0);
      await page.screenshot({ path: join(root, info.theme + width + ".png") });
      await page.getByLabel("Toggle theme").click();
    }
  }
  console.log("PASS six workspace viewport and theme captures", root);
  await size(1440, 900);
  await btn("Audio workspace").click();
  await expect(page.getByLabel("Track mixer")).toBeVisible();
  const slider = page.getByLabel("A1 fader", { exact: true });
  const r = await slider.boundingBox();
  await page.mouse.move(r.x + r.width / 2, r.y + 5);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2, r.y + r.height * 0.66, {
    steps: 10,
  });
  await page.mouse.up();
  await wait(440);
  const mix = async () =>
    (await invoke("load_project")).project.tracks.find(
      (t) => t.kind === "audio",
    )?.mix?.db ?? 0;
  assert.notEqual(await mix(), 0);
  await page.screenshot({ path: join(root, "audio.png") });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Control+z");
  await wait(460);
  assert.equal(await mix(), 0);
  console.log("PASS mixer gesture produced one undo");
  await btn("Color workspace").click();
  for (const mode of ["Waveform", "Histogram", "RGB parade", "Vectorscope"]) {
    await btn(mode).click();
    await wait(145);
    const scope = page.getByLabel(mode + " scope", { exact: true });
    await expect(scope).toBeVisible();
    const stats = await scope.evaluate((c) => {
      const g = c.getContext("webgl2"),
        p = new Uint8Array(c.width * c.height * 4);
      g.readPixels(0, 0, c.width, c.height, g.RGBA, g.UNSIGNED_BYTE, p);
      let n = 0;
      for (let i = 0; i < p.length; i += 4)
        if (Math.max(p[i], p[i + 1], p[i + 2]) > 30) n++;
      return [n, g.getError()];
    });
    assert.equal(stats[1], 0);
    assert(stats[0] > 0, mode + " is blank");
    if (mode === "RGB parade")
      await page.screenshot({ path: join(root, "color.png") });
  }
  console.log("PASS four GPU scopes show signal");
  await btn("Edit workspace").click();
  await page.locator(".nle-clip:not(.sound)").first().click();
  await btn("Video").click();
  await page.locator(".matte9 summary").click();
  await page.locator(".matte9 select").last().selectOption("2");
  await page.getByLabel("mask width keyframe", { exact: true }).click();
  await wait(500);
  const clip = (await invoke("load_project")).project.tracks[0].clips[0];
  assert.equal(clip.matte.shape, 2);
  assert.equal(clip.curves.maskWidth.length, 1);
  console.log("PASS mask and animation saved");
  await page.keyboard.press("Control+k");
  await expect(page.getByLabel("Find a command")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.activeElement?.blur());
  await wait(800);
  const count = await page.evaluate(async () => {
    let n = 0;
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) =>
      raf((t) => {
        n++;
        cb(t);
      });
    await new Promise((r) => setTimeout(r, 500));
    window.requestAnimationFrame = raf;
    return n;
  });
  assert.equal(count, 0);
  console.log("PASS idle rAF stopped");
  const target = page.locator(".nle-clip.picture").first();
  await target.click({ button: "right" });
  await page.getByText("Create compound clip", { exact: true }).click();
  const wrap = page
    .locator(".nle-clip")
    .filter({ hasText: "Compound clip" })
    .first();
  await expect(wrap).toBeVisible();
  await wrap.dblclick();
  await expect(btn("Parent timeline")).toBeVisible();
  await page.getByLabel("Add visual track").click();
  await wait(500);
  const parent = (await invoke("load_project")).project;
  const nested = parent.tracks.flatMap((t) => t.clips).find((c) => c.compound);
  assert(
    nested?.compound.tracks.filter((t) => t.kind === "visual").length >= 2,
  );
  await btn("Parent timeline").click();
  await expect(wrap).toBeVisible();
  console.log("PASS nested timeline saved within its parent");
  await session.send("Emulation.clearDeviceMetricsOverride");
}
