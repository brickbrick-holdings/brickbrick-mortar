import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tsImport } from "tsx/esm/api";
export async function check({ page, root, invoke }) {
  const { blank, insert, title } = await tsImport(
    "../apps/web/src/studio/model.ts",
    import.meta.url,
  );
  const path = join(root, "creative.mp4");
  const ff = (...args) =>
    execFileSync(
      resolve(".tools/ffmpeg.exe"),
      ["-v", "error", "-xerror", ...args],
      { windowsHide: true },
    );
  ff(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=640x360:rate=30:duration=3,drawbox=x=288:y=167:w=32:h=13:c=white:t=fill,drawbox=x=320:y=180:w=32:h=13:c=black:t=fill",
    "-f",
    "lavfi",
    "-i",
    "anoisesrc=seed=36:r=48000:d=3:a=0.2",
    "-ac",
    "2",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    path,
  );
  const a = await invoke("import_media", { path });
  const p = blank("Creative"),
    { revision } = await invoke("load_project");
  p.assets = [a];
  const c = insert(p, a, 0);
  title(p, 0, "Pin here", false, 90);
  const music = p.tracks[2].clips[0];
  music.beats = [15];
  music.beatMarks = [{ frame: 15, kind: "kick", strength: 1 }];
  p.transcripts = {
    [a.id]: [
      { word: "A", start: 0, end: 0.4 },
      { word: "um", start: 0.5, end: 0.8 },
      { word: "story", start: 1, end: 1.6 },
    ],
  };
  await invoke("save_project", { project: p, revision });
  await page.reload();
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const read = async () => (await invoke("load_project")).project;
  const poll = (fn) =>
    expect.poll(async () => fn(await read()), { timeout: 12000 });
  const select = async () => {
    await page.locator('[data-clip-id="' + c.id + '"]').click();
    if (!(await btn("Video").isVisible())) await btn("Clip panel").click();
    await btn("Video").click();
  };
  await select();
  await page.getByText("Audio modulation", { exact: true }).click();
  await btn("Create reactive keyframes").click();
  await poll((p) =>
    p.tracks[0].clips[0].curves?.scale?.some(
      (k) => k.frame === 15 && k.value > 1,
    ),
  ).toBeTruthy();
  console.log("PASS reactive scale at kick");
  await page.keyboard.press("Control+z");
  await poll((p) => !p.tracks[0].clips[0].curves?.scale?.length).toBeTruthy();
  await select();
  await page.locator("summary").filter({ hasText: "Effects ·" }).click();
  await page.getByLabel("Add effect", { exact: true }).selectOption("1");
  await poll((p) => p.tracks[0].clips[0].effects?.[0]?.kind).toBe(1);
  await page.getByText("Point tracker", { exact: true }).click();
  const program = page.getByLabel("Program preview", { exact: true });
  await page.getByLabel("Tracking destination").selectOption("mosaic");
  await btn("Choose tracking point").click();
  await program.click();
  await poll((p) => p.tracks[0].clips[0].curves?.mosaicX?.length).toBe(
    c.duration,
  );
  await page.keyboard.press("Control+z");
  await poll((p) => !p.tracks[0].clips[0].curves?.mosaicX).toBeTruthy();
  await page
    .getByLabel("Tracking destination")
    .selectOption(p.tracks[1].clips[0].id);
  await btn("Choose tracking point").click();
  await program.click();
  await poll((p) => p.tracks[1].clips[0].curves?.x?.length).toBe(c.duration);
  await page.getByLabel("Tracking destination").selectOption("");
  await btn("Choose tracking point").click();
  await program.click();
  await poll((p) => p.aspect).toBe("9:16");
  console.log("PASS chroma key, tracker pin, portrait");
  await page.getByLabel("On-screen controls").selectOption("Pen mask");
  const svg = page.getByLabel("Draw pen mask");
  const bounds = await svg.boundingBox();
  for (const [x, y] of [
    [0.22, 0.24],
    [0.8, 0.31],
    [0.65, 0.84],
  ])
    await svg.click({
      position: { x: bounds.width * x, y: bounds.height * y },
    });
  await poll((p) => p.tracks[0].clips[0].pen?.points?.length).toBe(3);
  await page.getByLabel("On-screen controls").selectOption("");
  console.log("PASS triangle pen mask");
  await btn("Captions panel").click();
  await btn("Add kinetic captions").click();
  await poll(
    (p) => p.tracks.flatMap((t) => t.clips).filter((v) => v.caption).length,
  ).toBe(3);
  await page.keyboard.press("Control+z");
  await poll(
    (p) => p.tracks.flatMap((t) => t.clips).filter((v) => v.caption).length,
  ).toBe(0);
  await page.locator(".words11").getByText("um", { exact: true }).click();
  await page.keyboard.press("Delete");
  await poll(
    (p) => p.transitions.filter((t) => t.kind === "power").length,
  ).toBe(1);
  const cut = await read();
  assert.equal(cut.tracks[2].clips.length, 2);
  assert.equal(cut.tracks[0].clips.length, 2);
  console.log("PASS transcript, captions, linked cut and crossfade");
  const delta = await invoke("align_audio", {
    a: a.id,
    b: a.id,
    startA: 0,
    startB: 0.125,
    duration: 1.6,
  });
  assert.ok(Math.abs(delta - 0.125) < 0.003, "waveform sync " + delta);
  for (const ext of ["wav", "flac", "aac", "mp4"]) {
    const file = join(root, "render." + ext);
    await invoke("export_project", {
      project: cut,
      path: file,
      height: 240,
      captions: true,
      normalize: false,
      portable: true,
      quality: "Custom",
      crf: 23,
      kbps: 1500,
    });
    ff("-i", file, "-f", "null", "-");
  }
  console.log("PASS waveform sync, lossless stems, AAC and custom MP4");
  if (process.argv.includes("--main10")) {
    const file = join(root, "hevc.mp4");
    await invoke("export_project", {
      project: { ...cut, colorSpace: "pq" },
      path: file,
      height: 1080,
      captions: true,
      normalize: false,
      hevc: true,
    });
    const format = execFileSync(
      resolve(".tools/ffprobe.exe"),
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,profile,pix_fmt,color_space,color_transfer,color_primaries,nb_frames",
        "-of",
        "csv=p=0",
        file,
      ],
      { encoding: "utf8", windowsHide: true },
    ).trim();
    assert.match(
      format,
      /hevc,Main 10,yuv420p10le,bt2020nc,smpte2084,bt2020,\d+/,
    );
    ff("-i", file, "-f", "null", "-");
    console.log("PASS Main 10 export", format);
  }
  await page.getByLabel("Sequence actions").selectOption("duplicate");
  await poll((p) => p.sequences?.length).toBe(1);
  console.log("PASS duplicate sequence persistence");
}
