import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect } from "@playwright/test";

export async function check({ invoke, page, root, sample, ff }) {
  const audio = join(root, "clicks.wav"),
    video = join(root, "red.mp4");
  const generate = (args) =>
    execFileSync(ff, ["-v", "error", ...args], { windowsHide: true });
  generate([
    "-f",
    "lavfi",
    "-i",
    "aevalsrc='if(lt(mod(t+0.3,0.5),0.025),0.6*sin(2*PI*220*t),0)':s=16000:d=7",
    audio,
  ]);
  generate([
    "-f",
    "lavfi",
    "-i",
    "color=red:s=160x90:r=30:d=7",
    "-c:v",
    "libx264",
    video,
  ]);
  const assets = [];
  for (const path of [video, audio, sample])
    assets.push(await invoke("import_media", { path }));
  const saved = await invoke("load_project"),
    p = saved.project;
  const original = p.tracks.flatMap((t) => t.clips).find((c) => c.assetId);
  const make = (i, id, start = 0) => ({
    ...original,
    id,
    name: id,
    assetId: assets[i].id,
    text: null,
    start,
    sourceIn: 0,
    duration: Math.min(210, Math.floor(assets[i].durationSec * p.fps)),
    scale: i ? 1 : 0.45,
    x: 0.5,
    y: 0.5,
    link: null,
    markers: [],
    keys: [],
    motion: [],
    beats: [],
  });
  p.tracks = ["visual", "audio", "audio"].map((kind, i) => ({
    id: "t" + i,
    kind,
    muted: false,
    solo: false,
    locked: false,
    clips: [make(i, ["Picture", "Music", "Dialogue"][i], i === 2 ? 30 : 0)],
  }));
  p.assets = assets;
  p.markers = [];
  p.transitions = [];
  p.name = "Rhythm verification";
  await invoke("save_project", { project: p, revision: saved.revision });
  await page.reload();
  await expect(page.getByLabel("Project title")).toHaveText(p.name);
  const music = page.getByLabel("Select clip Music", { exact: true }),
    picture = page.getByLabel("Select clip Picture", { exact: true });
  await music.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Detect Beats" }).click();
  await expect(page.locator(".ruler3 .beat-tick")).toHaveCount(14);
  await music.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Auto-Duck Under Dialogue" })
    .click();
  const stored = async (id) =>
    (await invoke("load_project")).project.tracks
      .flatMap((t) => t.clips)
      .find((c) => c.id === id);
  await expect
    .poll(
      async () => Math.min(...(await stored("Music")).keys.map((k) => k.db)),
      { timeout: 90000 },
    )
    .toBe(-12);
  const envelope = (await stored("Music")).keys;
  assert.equal(envelope[0].db, 0);
  assert.equal(envelope.at(-1).db, 0);
  await picture.click();
  await page
    .getByLabel("Assistant message")
    .fill("add screen shake on beat with the song");
  await page.getByLabel("Send message").click();
  await page.getByText("Review changes", { exact: true }).click();
  await expect(page.getByText(/Shake Picture on 14 beats/)).toBeVisible();
  await page.getByText("Keep selected", { exact: true }).click();
  await expect
    .poll(async () => (await stored("Picture")).motion.length)
    .toBeGreaterThan(40);
  const moveTo = async (f) => {
    const ppf = Number(
      await page.locator("[data-ppf]").first().getAttribute("data-ppf"),
    );
    await page
      .locator(".ticks")
      .click({ position: { x: (f + 0.1) * ppf, y: 10 } });
  };
  const pixel = () =>
    page
      .getByLabel("Program preview")
      .evaluate(
        (c) =>
          c
            .getContext("2d")
            .getImageData(
              Math.floor(c.width * 0.732),
              Math.floor(c.height * 0.5),
              1,
              1,
            ).data[0],
      );
  await moveTo(2);
  await expect.poll(pixel).toBeLessThan(35);
  await moveTo(6);
  await expect.poll(pixel).toBeGreaterThan(200);
  await picture.click();
  await page.getByLabel("Transform keyframes").waitFor();
  for (const theme of ["light", "dark"]) {
    if ((await page.locator("html").getAttribute("data-theme")) !== theme)
      await page.getByLabel("Toggle theme").click();
    await music.click({ button: "right" });
    await page.screenshot({ path: join(root, "menu-" + theme + ".png") });
    await page.keyboard.press("Escape");
  }
  console.log(
    "PASS native local speech ducking, context-menu beats, reviewed shake, editable keys and on-beat canvas pixels",
    envelope.length,
    "volume keys",
  );
}
