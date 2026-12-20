import { expect } from "@playwright/test";
import { tsImport } from "tsx/esm/api";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
export async function check({ invoke, root, page }) {
  page.setDefaultTimeout(6000);
  const { clip, blank, track } = await tsImport(
    "../apps/web/src/studio/model.ts",
    import.meta.url,
  );
  const path = join(root, "strip.mp4");
  execFileSync(
    resolve(".tools/ffmpeg.exe"),
    [
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=480x270:rate=30:duration=7",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=500:duration=7",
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
  const media = await invoke("import_media", { path });
  const p = blank("Studio test"),
    prev = await invoke("load_project");
  p.projectId = prev.project.projectId;
  p.fps = 30;
  p.assets = [media];
  p.tracks = [track("visual"), track("audio")];
  const v = clip("Clock", 0, 120),
    a = clip("Sound", 0, 120);
  a.assetId = v.assetId = media.id;
  a.link = v.link = crypto.randomUUID();
  p.tracks[0].clips = [v];
  p.tracks[1].clips = [a];
  const save = async (project) => {
    const old = await invoke("load_project");
    await invoke("save_project", { revision: old.revision, project });
    await page.reload();
    await expect(page.getByLabel("Program preview")).toHaveAttribute(
      "data-frame",
      "0",
      { timeout: 20000 },
    );
  };
  await save(p);
  if (process.argv.includes("--dense")) {
    const { dense } = await import("./studio9-native.mjs");
    for (let i = 0; i < 5; i++) {
      if (i) await save(p);
      await dense({ page, invoke });
    }
    return;
  }
  const btn = (name) => page.getByRole("button", { name, exact: true }).first();
  const wait = (ms) => page.waitForTimeout(ms);
  const monitor = page.getByLabel("Program preview");
  const video = page.locator('[data-clip-id="' + v.id + '"]');
  const slider = (name) =>
    page.getByRole("slider", { name, exact: true }).first();
  const pixels = async () => {
    await wait(220);
    return monitor.screenshot({ animations: "disabled" });
  };
  const load = async () => (await invoke("load_project")).project;
  const undo = async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("Control+z");
  };
  const tab = async (name) => {
    await page
      .locator(".inspector-tabs")
      .getByRole("button", { name, exact: true })
      .click();
  };
  await video.click();
  if (!(await page.locator(".inspector-tabs").isVisible()))
    await btn("Clip panel").click();
  await tab("Video");
  await page.evaluate(() => document.activeElement?.blur());
  for (let i = 0; i < 16; i++) await page.keyboard.press("ArrowRight");
  await wait(400);
  console.log("frame", await monitor.getAttribute("data-frame"));
  const input = async (name, want) => {
    const el = slider(name);
    await el.locator("b").click();
    const box = page.getByLabel(name + " exact value", { exact: true }).first();
    for (const partial of ["", "-", "."]) {
      await box.fill(partial);
      await expect(box).toHaveValue(partial);
    }
    await box.fill(String(want));
    await box.press("ArrowUp");
    await box.press("ArrowDown");
    await box.fill(String(want));
    await box.press("Enter");
  };
  // Measure the audible result on the Program meter, independent of
  // colours and motion in the video. Sample a steady 500 Hz tone.
  const meterPixels = async () => {
    await btn("Go to start").click();
    await btn("Play").click();
    await wait(620);
    const peaks = await page
      .getByLabel("Stereo peak meter")
      .evaluate(async (canvas) => {
        const ctx = canvas.getContext("2d");
        const samples = [[], []];
        for (let n = 0; n < 9; n++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          for (const i of [0, 1]) {
            const rgba = ctx.getImageData(10, 4 + i * 12, 48, 1).data;
            let count = 0;
            for (let x = 0; x < rgba.length; x += 4)
              if (
                (rgba[x] === 114 && rgba[x + 1] === 188) ||
                (rgba[x] === 243 && rgba[x + 1] === 176)
              )
                count++;
            samples[i].push(count);
          }
        }
        return samples.map((lane) => lane.sort((a, b) => a - b)[4]);
      });
    await btn("Pause").click();
    assert(
      peaks.every((x) => x > 0),
      "Missing audio on stereo meter",
    );
    return peaks;
  };
  const number = async (name, want, actual = want, visual = true) => {
    const el = slider(name);
    const val = async () => Number(await el.getAttribute("aria-valuenow"));
    const equal = async (x) =>
      expect.poll(val, { timeout: 1700 }).toBeCloseTo(x, 4);
    await el.scrollIntoViewIfNeeded();
    const start = await val();
    const bounds = await el.boundingBox();
    const dir =
      Number(await el.getAttribute("aria-valuemax")) === start ? -1 : 1;
    const x = bounds.x + 28,
      y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dir * 21, y, { steps: 6 });
    await page.mouse.up();
    assert.notEqual(await val(), start, name + " drag");
    await undo();
    await equal(start);
    await el.press(dir < 0 ? "ArrowDown" : "ArrowUp");
    assert.notEqual(await val(), start, name + " arrow");
    await undo();
    await equal(start);
    await el.focus();
    await el.hover();
    await page.mouse.wheel(0, -dir * 120);
    await expect.poll(val).not.toBe(start);
    await undo();
    await equal(start);
    const before = visual ? await pixels() : await meterPixels();
    await input(name, want);
    await equal(actual);
    if (visual)
      assert(!(await pixels()).equals(before), name + " monitor unchanged");
    else {
      const after = await meterPixels();
      console.log("Meter pixels", name, before, after);
      assert(
        before[0] - after[0] >= 2,
        name + " did not change the left channel",
      );
      if (name === "Pan") assert(Math.abs(before[1] - after[1]) <= 1);
      else
        assert(
          before[1] - after[1] >= 2,
          name + " did not change the right channel",
        );
    }
    await undo();
    await equal(start);
    await input(name, want);
    await equal(actual);
    await el.locator("span").dblclick();
    await equal(start);
    await undo();
    await equal(actual);
    await btn("Reset " + name).click();
    await equal(start);
    console.log("PASS adjust", name, visual ? "program pixels" : "audio");
  };
  if (process.argv.includes("--features")) {
    const before = await pixels();
    await btn("Isolate Subject / Remove Background").click();
    await expect(slider("Separation")).toBeVisible();
    assert(!(await pixels()).equals(before), "No foreground mask");
    await input("Background blur", 0.55);
    await wait(330);
    assert(
      Math.abs((await load()).tracks[0].clips[0].subject.blur - 0.55) < 1e-6,
    );
    await btn("Remove subject mask").click();
    console.log("PASS local foreground matte, blur and saved mask");
    if (!(await btn("New folder").isVisible()))
      await btn("Media panel").click();
    await btn("New folder").click();
    const folder = page.getByRole("textbox", {
      name: "Folder name",
      exact: true,
    });
    await folder.fill("Reel");
    await folder.press("Enter");
    await btn("New folder").click();
    await folder.fill("Takes");
    await folder.press("Enter");
    await btn("Rename").click();
    await folder.fill("Selects");
    await folder.press("Enter");
    await btn("All folders").click();
    const asset = page.locator(".asset3").first();
    await asset.click({ button: "right" });
    await btn("Terracotta").click();
    const bounds = await asset.boundingBox(),
      dest = await btn("Selects").boundingBox();
    await page.mouse.move(bounds.x + 10, bounds.y + 10);
    await page.mouse.down();
    await page.mouse.move(dest.x + 8, dest.y + 8, { steps: 9 });
    await page.mouse.up();
    await btn("Selects").click();
    await expect(asset).toBeVisible();
    await btn("Filter unused").click();
    await expect(asset).not.toBeVisible();
    await btn("Filter video").click();
    await expect(asset).toBeVisible();
    await video.click({ button: "right" });
    await page
      .locator(".clip-menu")
      .getByRole("button", { name: "Sage" })
      .click();
    await wait(420);
    const doc = await load(),
      o = doc.organization;
    assert.equal(o.folders[1].parent, o.folders[0].id);
    assert.equal(o.labels[media.id], 0);
    assert.equal(o.files[media.id], o.folders[1].id);
    assert.equal(doc.tracks[0].clips[0].labelColor, 2);
    console.log("PASS nested folders, drag, smart filters and label colors");
    const src = doc.tracks[0].clips[0];
    src.curves = {
      scale: [
        { frame: 0, value: 1, mode: "Linear" },
        { frame: 60, value: 1.6, mode: "Linear" },
      ],
    };
    src.exposure = 0.75;
    src.blur = 6;
    src.gainDb = -8;
    for (const i of [1, 2]) {
      const dst = clip("Target " + i, 120 * i, 90);
      dst.assetId = media.id;
      doc.tracks[0].clips.push(dst);
    }
    const sound = doc.tracks[1].clips[0];
    sound.curves = {
      speed: [
        { frame: 0, value: 0.5, mode: "Auto Bezier" },
        { frame: 70, value: 1.6, mode: "Linear" },
      ],
    };
    await save(doc);
    const wav = await invoke("ramp_audio", { project: doc, clipId: sound.id });
    const data = await readFile(wav);
    assert.equal(data.subarray(0, 4).toString(), "RIFF");
    assert(data.length >= 4 * 48000 * 8);
    console.log("PASS speed ramp preview", data.length);
    await video.click();
    if (!(await page.locator(".inspector-tabs").isVisible()))
      await btn("Clip panel").click();
    await tab("Video");
    await page
      .getByText("Value & velocity graph", { exact: true })
      .first()
      .click();
    await btn("Expo Out").click();
    await wait(340);
    assert.deepEqual(
      (await load()).tracks[0].clips[0].curves.scale[0].outgoing.map(
        (n) => +n.toFixed(2),
      ),
      [0.16, 0.6],
    );
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("Control+Alt+c");
    for (const i of [1, 2])
      await page
        .locator('[data-clip-id="' + doc.tracks[0].clips[i].id + '"]')
        .click({ modifiers: i === 2 ? ["Shift"] : [] });
    await page.keyboard.press("Control+Alt+v");
    const dlg = page.locator("dialog[open]");
    await dlg.getByRole("checkbox", { name: "Audio" }).uncheck();
    await dlg.getByRole("checkbox", { name: "Transform" }).uncheck();
    await btn("Apply attributes").click();
    await wait(450);
    for (const d of (await load()).tracks[0].clips.slice(1)) {
      assert.equal(d.exposure, 0.75);
      assert.equal(d.blur, 6);
      assert.equal(d.gainDb, 0);
      assert(!d.curves?.scale?.length);
    }
    console.log("PASS easing and selective multi-clip paste");
  } else {
    if (!process.argv.includes("--audio-only")) {
      await tab("Color");
      for (const [name, x] of [
        ["Exposure (EV)", -1.25],
        ["Contrast", 0.56],
        ["Saturation", 0.1],
        ["Temperature", -0.55],
      ])
        await number(name, x);
      await tab("Video");
      for (const [name, x, val] of [
        ["Scale", 67, 0.67],
        ["Rotation", -27.5],
        ["Horizontal position", 0.31],
        ["Vertical position", 0.27],
        ["Opacity", 44, 0.44],
        ["Fade in (s)", 3.5],
        ["Fade out (s)", 3.9],
      ])
        await number(name, x, val);
      await page.getByText("Mask, crop and blend", { exact: true }).click();
      await page.locator(".matte9 select").nth(1).selectOption("2");
      await number("Feather", 0.6);
      await tab("Speed");
      await number("Speed multiplier", 1.5);
    }
    await tab("Audio");
    await number("Gain (dB)", -4.5, -4.5, false);
    await number("Pan", 0.65, 0.65, false);
    await page.getByText("Voice master", { exact: true }).click();
    await input("EQ gain (dB)", -12);
    await number("EQ frequency (Hz)", 500, 500, false);
    console.log("PASS stereo meter pixels");
    await input("EQ frequency (Hz)", 500);
    await wait(550);
    const doc = await load();
    const settings = doc.tracks.find((t) => t.kind === "audio").clips[0]
      .voiceMaster;
    assert.equal(settings.live, true);
    assert.equal(settings.hz, 500);
    const rms = async (live) => {
      settings.live = live;
      const path = join(root, "eq-" + live + ".wav");
      await invoke("export_project", {
        project: doc,
        path,
        height: 240,
        captions: false,
        normalize: false,
        portable: true,
        quality: "Balanced",
      });
      const pcm = execFileSync(
        resolve(".tools/ffmpeg.exe"),
        [
          "-loglevel",
          "error",
          "-ss",
          "0.5",
          "-i",
          path,
          "-t",
          "1",
          "-ac",
          "1",
          "-f",
          "f32le",
          "pipe:1",
        ],
        { windowsHide: true },
      );
      assert(pcm.length >= 16000);
      let sum = 0;
      for (let i = 0; i < pcm.length; i += 4) sum += pcm.readFloatLE(i) ** 2;
      return Math.sqrt(sum / (pcm.length / 4));
    };
    const changeDb = 20 * Math.log10((await rms(true)) / (await rms(false)));
    assert(Math.abs(changeDb + 12) < 0.5, "Wrong EQ response: " + changeDb);
    console.log("PASS native EQ export", changeDb.toFixed(2), "dB");
  }
}
