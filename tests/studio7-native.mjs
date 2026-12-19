import { strict as assert } from "node:assert";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { expect } from "@playwright/test";
export async function check({ root, ff, invoke, page }) {
  const run = (...args) =>
    execFileSync(ff, ["-v", "error", "-nostdin", ...args], {
      windowsHide: true,
      maxBuffer: 8000000,
    });
  const { project } = await invoke("load_project");
  await page.evaluate(() => {
    const original = AudioParam.prototype.linearRampToValueAtTime;
    window.ramps = [];
    AudioParam.prototype.linearRampToValueAtTime = function (v, t) {
      window.ramps.push(v);
      return original.call(this, v, t);
    };
  });
  for (let i = 0; i < 2; i++) {
    await page.getByLabel("Play", { exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => window.ramps.some((x) => x > 0)))
      .toBe(true);
    await page.evaluate(() => (window.ramps = []));
    await page.getByLabel("Pause", { exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => window.ramps.at(-1)))
      .toBe(0.0001);
    await page.evaluate(() => (window.ramps = []));
  }
  console.log(
    "PASS two playback cycles scheduled release to 0.0001 and resumed with a gain ramp",
  );
  const title = page.locator(".nle-clip.titleclip").first();
  await title.click();
  await page.getByLabel("Outline", { exact: true }).check();
  await page.getByLabel("Background box", { exact: true }).check();
  await expect(page.getByLabel(/Corner radius/)).toBeVisible();
  const handle = await title.locator(".fade-handle").first().boundingBox();
  await page.mouse.move(handle.x + 4, handle.y + 4);
  await page.mouse.down();
  await page.mouse.move(handle.x + 20, handle.y + 4, { steps: 4 });
  await expect(page.locator(".drag-tip").first()).toContainText("Fade in:");
  await page.mouse.up();
  await expect
    .poll(async () =>
      Number(
        await page.getByLabel("Fade in (s)", { exact: true }).inputValue(),
      ),
    )
    .toBeGreaterThan(0);
  console.log(
    "PASS video fade handle, tooltip, inspector and stroke/box controls",
  );
  const audio = project.tracks.find((t) => t.kind === "audio").clips[0];
  const v = project.tracks.find(
    (t) => t.kind === "visual" && t.clips.some((c) => c.assetId),
  );
  const song = join(root, "pulse.wav");
  run(
    "-f",
    "lavfi",
    "-i",
    "aevalsrc=if(lt(mod(t\\,0.5)\\,0.05)\\,0.8*sin(2*PI*120*t)\\,0):s=48000:d=6",
    song,
  );
  const music = await invoke("import_media", { path: song });
  const mix = await invoke("master_audio", {
    id: music.id,
    hz: 120,
    q: 1,
    gain: 3,
    threshold: -12,
  });
  assert.ok(Number.isFinite(mix.lufs) && mix.asset.hasAudio);
  console.log("PASS measured master", mix.lufs.toFixed(2), "LUFS");
  project.assets.push(music);
  Object.assign(audio, {
    assetId: music.id,
    duration: 180,
    sourceIn: 0,
    beats: [],
    link: null,
  });
  const start = performance.now();
  const plan = await invoke("director", {
    project,
    ids: [v.clips[0].id],
    recipe: "hype",
    strength: 1,
    stride: 1,
    half: false,
  });
  const cuts = plan.project.tracks
    .find((t) => t.id === v.id)
    .clips.filter((c) => c.id.startsWith("cut_"));
  const pulses = plan.project.tracks.find((t) => t.kind === "audio").clips[0]
    .beats;
  assert.ok(
    cuts.length >= 3 &&
      cuts.every((c) => pulses.includes(c.start) && c.motion.length),
  );
  assert.ok(plan.passes <= 4 && plan.project.transitions.length > 0);
  console.log(
    "PASS Director",
    cuts.length,
    "cuts",
    pulses.length,
    "onsets in",
    Math.round(performance.now() - start),
    "ms",
  );
  const sample = project.tracks.flatMap((t) => t.clips).find((c) => c.text);
  const style = {
    outline: "#00ff00",
    stroke: 12,
    background: "#ff0000",
    alpha: 1,
    padding: 64,
    radius: 56,
  };
  Object.assign(sample, {
    text: "MORTAR",
    fontSize: 220,
    titleStyle: style,
    x: 0.5,
    y: 0.5,
    duration: 30,
    fadeIn: 10,
    fadeOut: 10,
    fadeBlack: false,
  });
  const doc = {
    ...project,
    tracks: [
      { ...v, clips: [sample] },
      { ...project.tracks.find((t) => t.kind === "audio"), clips: [] },
    ],
    aspect: "16:9",
    markers: [],
    transitions: [],
  };
  const png = await invoke("title_image", {
    id: sample.fontId || "",
    text: sample.text,
    color: sample.color,
    size: (sample.fontSize * 240) / 1080,
    width: 426,
    height: 240,
    style,
  });
  const pixels = (path, frame) =>
    run(
      "-ss",
      String(frame / 30),
      "-i",
      path,
      "-an",
      "-frames:v",
      "1",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "pipe:1",
    );
  const output = join(root, "style.mp4");
  await invoke("export_project", {
    project: doc,
    path: output,
    height: 240,
    captions: true,
    normalize: false,
  });
  const preview = pixels(png, 0),
    full = pixels(output, 15);
  const brightness = (b) => b.reduce((a, n) => a + n, 0) / b.length;
  const ratio = (f) => brightness(pixels(output, f)) / brightness(full);
  assert.ok(
    ratio(0) < 0.05 &&
      Math.abs(ratio(5) - 0.5) < 0.12 &&
      Math.abs(ratio(25) - 0.5) < 0.12,
  );
  let stroke = 0,
    box = 0;
  for (let i = 0; i < full.length; i += 3) {
    if (full[i + 1] > full[i] + 60) stroke++;
    if (full[i] > full[i + 1] + 60) box++;
  }
  assert.ok(stroke > 80 && box > 800);
  assert.ok(Math.abs(brightness(preview) - brightness(full)) < 5);
  console.log(
    "PASS exported fades at frames 0/5/15/25 and colored title",
    stroke,
    box,
    "pixels",
  );
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  const edit = page.locator(".director-tools");
  await edit.locator("summary").click();
  await edit.getByText("Check my edit", { exact: false }).first().click();
  await page
    .getByText("Review changes", { exact: true })
    .last()
    .click({ timeout: 12000 });
  await page.getByText("Keep selected", { exact: true }).last().click();
  await page.locator(".thread3").getByText("Undo", { exact: true }).click();
  await expect(page.getByText("Undone", { exact: true })).toBeVisible();
  console.log("PASS review branch, apply and inline Undo");
}
