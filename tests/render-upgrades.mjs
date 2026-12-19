import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { join } from "node:path";
export async function checkUpgrades({
  exec,
  root,
  ff,
  probe,
  invoke,
  clip,
  track,
  pixel,
  page,
}) {
  const input = join(root, "stereo-sequence.mkv");
  exec(ff, [
    "-f",
    "lavfi",
    "-i",
    "color=red:s=160x120:r=30:d=1",
    "-f",
    "lavfi",
    "-i",
    "color=blue:s=160x120:r=30:d=1",
    "-f",
    "lavfi",
    "-i",
    "aevalsrc=0.3*sin(2*PI*440*t)|0.3*sin(2*PI*880*t):s=48000:d=2",
    "-filter_complex",
    "[0:v][1:v]concat=n=2:v=1:a=0[v]",
    "-map",
    "[v]",
    "-map",
    "2:a",
    "-c:v",
    "libx264",
    "-c:a",
    "pcm_s16le",
    input,
  ]);
  const asset = await invoke("import_media", { path: input });
  const template = {
    version: 3,
    schemaVersion: 4,
    projectId: "render-upgrades",
    name: "Upgrade verification",
    fps: 30,
    aspect: "4:3",
    assets: [asset],
    markers: [],
    transitions: [],
  };
  async function render(name, audio = {}, video = {}, settings = {}) {
    const path = join(root, name + ".mp4");
    const p = { ...template, ...settings };
    const base = {
      ...clip("tone", asset, 0),
      duration: Math.floor((2 * p.fps) / (audio.speed || 1)),
      maintainPitch: true,
    };
    p.tracks = [
      track("video", "visual", [
        { ...base, id: "picture", speed: audio.speed || 1, ...video },
      ]),
      track("sound", "audio", [{ ...base, ...audio }]),
    ];
    await invoke("export_project", {
      project: p,
      path,
      height: p.aspect === "custom" ? 0 : 240,
      captions: true,
      normalize: false,
    });
    return path;
  }
  function amplitudes(file, channel) {
    const pcm = exec(ff, [
      "-ss",
      "0.3",
      "-t",
      "0.2",
      "-i",
      file,
      "-vn",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-f",
      "f32le",
      "pipe:1",
    ]);
    const count = pcm.length / 8;
    return [440, 880, 1760].map((f) => {
      let x = 0,
        y = 0;
      for (let i = 0; i < count; i++) {
        const value = pcm.readFloatLE(8 * i + 4 * channel),
          phase = (2 * Math.PI * f * i) / 48000;
        x += value * Math.cos(phase);
        y += value * Math.sin(phase);
      }
      return (2 * Math.hypot(x, y)) / count;
    });
  }
  const stream = (file) =>
    JSON.parse(
      exec(probe, [
        "-select_streams",
        "v",
        "-show_streams",
        "-of",
        "json",
        file,
      ]),
    ).streams[0];
  for (const [fill, wanted] of [
    [
      "stereo",
      [
        [1, 0],
        [0, 1],
      ],
    ],
    [
      "leftFromRight",
      [
        [0, 1],
        [0, 1],
      ],
    ],
    [
      "rightFromLeft",
      [
        [1, 0],
        [1, 0],
      ],
    ],
    [
      "mono",
      [
        [1, 1],
        [1, 1],
      ],
    ],
  ]) {
    const file = await render(fill, { fill });
    for (const ch of [0, 1]) {
      const a = amplitudes(file, ch);
      for (const f of [0, 1])
        assert.ok(
          wanted[ch][f] ? a[f] > 0.09 : a[f] < 0.015,
          fill + " channel " + ch + " amplitudes " + a,
        );
    }
    const v = stream(file);
    assert.equal(v.width / v.height, 4 / 3);
  }
  const clickFile = join(root, "rhythm-clicks.wav");
  exec(ff, [
    "-f",
    "lavfi",
    "-i",
    "aevalsrc=if(lt(mod(t+0.3\\,0.5)\\,0.025)\\,0.6*sin(2*PI*220*t)\\,0):s=16000:d=2",
    clickFile,
  ]);
  const clicks = await invoke("import_media", { path: clickFile }),
    ticks = await invoke("detect_beats", {
      id: clicks.id,
      start: 0,
      duration: 2,
    });
  assert.equal(ticks.length, 4);
  assert.ok(ticks.every((t, i) => Math.abs(t - (0.2 + 0.5 * i)) <= 0.025));
  const { tsImport } = await import("tsx/esm/api");
  const { beatMotion, duckEnvelope } = await tsImport(
    "../apps/web/src/studio/rhythm.ts",
    import.meta.url,
  );
  const baseline = { ...clip("shake", asset, 0), x: 0.5, y: 0.5, scale: 0.45 };
  const motion = beatMotion(
    baseline,
    ticks.map((t) => Math.round(t * 30)),
    30,
    false,
    1,
  );
  const keys = duckEnvelope(baseline, [[12, 24]], 30, -12);
  const fx = await render("beat-shake-dialogue", { keys }, { motion });
  // The right edge of the red rectangle crosses this pixel during the first shake.
  const baselinePixel = pixel(fx, 0.1, 235, 120),
    beatPixel = pixel(fx, ticks[0], 235, 120);
  assert.ok(
    baselinePixel[0] < 30 && beatPixel[0] > 150,
    "onset export pixels " + [baselinePixel, beatPixel],
  );
  const rmsAt = (time) => {
    const pcm = exec(ff, [
      "-ss",
      String(time),
      "-t",
      "0.05",
      "-i",
      fx,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-f",
      "f32le",
      "pipe:1",
    ]);
    let sum = 0;
    for (let i = 0; i < pcm.length; i += 4) sum += pcm.readFloatLE(i) ** 2;
    return Math.sqrt(sum / (pcm.length / 4));
  };
  const unducked = rmsAt(0.1),
    spoken = rmsAt(0.5),
    recovered = rmsAt(1.1);
  assert.ok(
    Math.abs(20 * Math.log10(spoken / unducked) + 12) < 0.8 &&
      Math.abs(20 * Math.log10(recovered / unducked)) < 0.8,
  );
  console.log(
    "PASS metronome onset times",
    ticks,
    "shake export pixels",
    baselinePixel,
    beatPixel,
    "dialogue dip dB",
    20 * Math.log10(spoken / unducked),
  );
  const reverse = await render(
    "fast-reverse",
    { speed: 2, reverse: true, maintainPitch: true, pan: -1 },
    { reverse: true },
  );
  assert.ok(amplitudes(reverse, 0)[0] > 0.2);
  assert.ok(Math.max(...amplitudes(reverse, 1)) < 0.01);
  assert.ok(pixel(reverse, 0.12, 130, 90)[2] > 200);
  assert.ok(pixel(reverse, 0.8, 130, 90)[0] > 200);
  assert.ok(Math.abs(+stream(reverse).duration - 1) < 0.05);
  const pitched = await render(
    "pitch-speed",
    { speed: 2, maintainPitch: false },
    { saturation: 0 },
  );
  assert.ok(amplitudes(pitched, 0)[1] > 0.2);
  const gray = pixel(pitched, 0.2, 130, 90);
  assert.ok(Math.max(...gray) - Math.min(...gray) < 7, "saturation " + gray);
  const custom = stream(
    await render(
      "custom-rate",
      {},
      {},
      { fps: 23.976, aspect: "custom", width: 803, height: 601 },
    ),
  );
  assert.equal(custom.width, 803);
  assert.equal(custom.height, 601);
  const [n, d] = custom.avg_frame_rate.split("/").map(Number);
  assert.ok(Math.abs(n / d - 23.976) < 0.001);
  const normalized = await invoke("normal_gain", {
    id: asset.id,
    start: 0,
    duration: 1,
    fill: "stereo",
    pan: 0,
  });
  assert.ok(
    normalized > 8 && normalized < 11,
    "normalization gain " + normalized,
  );
  const saved = await invoke("load_project");
  const doc = {
    ...template,
    name: "Reverse preview",
    tracks: [
      track("v", "visual", [
        { ...clip("reversed-video", asset, 0), reverse: true },
      ]),
      track("a", "audio", [{ ...clip("metered", asset, 0), pan: -1 }]),
    ],
  };
  await invoke("save_project", { revision: saved.revision, project: doc });
  await page.reload();
  await expect(page.getByLabel("Project title")).toHaveText(doc.name);
  const screen = page.getByLabel("Program preview");
  const preview = () =>
    screen.evaluate((c) =>
      Array.from(
        c.getContext("2d").getImageData(c.width / 2, c.height / 2, 1, 1).data,
      ),
    );
  await expect
    .poll(async () => (await preview())[2], { timeout: 15000 })
    .toBeGreaterThan(180);
  await page.getByLabel("Play", { exact: true }).click();
  // Read the idle channel's expected green component from the active theme.
  const trough = await page.getByLabel("Stereo peak meter").evaluate((el) => {
    const canvas = document.createElement("canvas");
    const g = canvas.getContext("2d");
    g.fillStyle = getComputedStyle(el).getPropertyValue("--meter-trough");
    g.fillRect(0, 0, 1, 1);
    return g.getImageData(0, 0, 1, 1).data[1];
  });
  assert(trough < 100);
  await expect
    .poll(() =>
      page.getByLabel("Stereo peak meter").evaluate((c) => {
        const ctx = c.getContext("2d");
        return [5, 17].map((y) => ctx.getImageData(18, y, 1, 1).data[1]);
      }),
    )
    .toEqual([188, trough]);
  await page.getByLabel("Pause", { exact: true }).click();
  await page.getByLabel("Go to start").click();
  await page.getByLabel("Select clip reversed-video").click();
  await page.getByRole("button", { name: "Color", exact: true }).click();
  await page.getByLabel("Saturation", { exact: true }).focus();
  await page.keyboard.press("Home");
  await expect
    .poll(async () => {
      const [r, g, b] = await preview();
      return Math.max(r, g, b) - Math.min(r, g, b);
    })
    .toBeLessThan(8);
  await expect
    .poll(
      async () =>
        (await invoke("load_project")).project.tracks[0].clips[0].saturation,
    )
    .toBe(0);
  await invoke("save_project", {
    revision: (await invoke("load_project")).revision,
    project: saved.project,
  });
  await page.reload();
  await expect(page.getByLabel("Project title")).toHaveText(saved.project.name);
  console.log(
    "PASS reverse proxy preview, stereo meter follows hard pan and Color inspector changes preview pixels",
  );
  console.log(
    "PASS decoded stereo routing, mono, pan, normalized gain, 2x pitch on/off, reversed frames, grayscale, 4:3 and 803x601 at 23.976 fps",
  );
}
