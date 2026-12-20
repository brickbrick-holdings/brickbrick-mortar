import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { readFile } from "node:fs/promises";
export async function check({ root, invoke, page, pid }) {
  if (process.argv.includes("--playback") || process.argv.includes("--polish"))
    return (await import("./playback-native.mjs")).playback({
      root,
      invoke,
      page,
    });
  const dialog = (name) =>
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        resolve("tests/save-dialog.ps1"),
        "-OwnerProcess",
        String(pid),
        "-Destination",
        join(root, name),
      ],
      { windowsHide: true, timeout: 30000 },
    );
  const wait = (ms) => page.waitForTimeout(ms),
    btn = (name) => page.getByRole("button", { name, exact: true });
  const state = async () => (await invoke("load_project")).project;
  const path = join(root, "rhythm.mp4");
  execFileSync(
    resolve(".tools/ffmpeg.exe"),
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=black:s=640x360:r=30:d=4,drawbox=color=white:t=fill:enable='between(t,1,1.99)+gte(t,3)',drawbox=x=44:y=46:w=44:h=44:color=red:t=fill:enable='between(t,2.2,2.4)'",
      "-f",
      "lavfi",
      "-i",
      "aevalsrc='if(lt(mod(t,0.5),0.065),0.7*sin(2*PI*t*if(lt(mod(t,1.5),0.5),75,if(lt(mod(t,1.5),1),270,10500))),0)':s=48000:d=4",
      "-ac",
      "2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      path,
    ],
    { windowsHide: true },
  );
  const a = await invoke("import_media", { path });
  const tools = join(root, "tools", "ffmpeg-9.1", "ffmpeg.exe");
  const { existsSync } = await import("node:fs");
  assert.ok(existsSync(join(root, "assets", a.id, "filmstrip.jpg")));
  assert.ok(
    Number.isFinite(
      await invoke("normal_gain", {
        id: a.id,
        start: 0,
        duration: 2,
        fill: "stereo",
        pan: 0,
      }),
    ),
  );
  for (const mode of ["half", "quarter"]) {
    let timer;
    try {
      await Promise.race([
        invoke("build_proxy", { id: a.id, mode, fps: 30 }),
        new Promise(
          (_, reject) =>
            (timer = setTimeout(
              () => reject(Error("Proxy timed out: " + mode)),
              30000,
            )),
        ),
      ]);
    } finally {
      clearTimeout(timer);
    }
    const file = join(root, "assets", a.id, "scrub-v2-" + mode + "-30.mp4");
    const frames = JSON.parse(
      execFileSync(
        resolve(".tools/ffprobe.exe"),
        [
          "-v",
          "error",
          "-select_streams",
          "v",
          "-show_entries",
          "frame=key_frame,width,pict_type",
          "-of",
          "json",
          file,
        ],
        { windowsHide: true },
      ),
    ).frames;
    assert.equal(frames.length, 120);
    assert.equal(frames[0].width, mode === "half" ? 320 : 160);
    const interval = mode === "quarter" ? 1 : 3;
    let last = -interval;
    frames.forEach((v, i) => {
      if (v.key_frame) last = i;
      assert.notEqual(v.pict_type, "B");
      assert.ok(i - last < interval, "GOP at frame " + i);
    });
  }
  const demo = await invoke("demo_media");
  assert.equal(demo.length, 4);
  assert.equal(existsSync(tools), false);
  console.log(
    "PASS native filmstrip, peak gain, all-intra quarter and short-GOP half proxies and example with no external runtime",
  );
  const plan = await invoke("template_video", {
    id: a.id,
    fps: 30,
    includeBeats: true,
  });
  console.log(
    "Template slots",
    plan.slots.map((s) => [
      s.start,
      s.duration,
      s.transition,
      s.marks.map((m) => m.kind),
    ]),
  );
  assert.deepEqual(
    plan.slots.map((s) => s.start),
    [0, 30, 60, 90],
  );
  const disk = JSON.parse(
    await readFile(join(root, "assets", a.id, "analysis.v1.json"), "utf8"),
  );
  const kinds = [...new Set(disk.beatMarks.map((m) => m.kind))].sort();
  for (const kind of ["kick", "snare", "hat"])
    assert.ok(kinds.includes(kind), kind);
  const { project, revision } = await invoke("load_project");
  project.assets = [a];
  await invoke("save_project", { project, revision });
  const verifyGrade = await (
    await import("./grade-native.mjs")
  ).localGrade(invoke);
  await page.reload();
  const media = page.locator(".asset3").first();
  await media.waitFor();
  await media.click();
  await wait(950);
  const original = await state();
  if (process.argv.includes("--feedback")) {
    const audio = original.tracks.find(
      (t) => t.kind === "audio" && t.clips.length,
    ).clips[0];
    const item = (id) => page.locator('[data-clip-id="' + id + '"]');
    await item(audio.id).click({ position: { x: 25, y: 10 } });
    await page
      .getByLabel("Assistant message")
      .fill("mark snares pink/purple, kicks red");
    await btn("Send message").click();
    await btn("Review changes").click({ timeout: 12000 });
    await btn("Keep selected").click();
    await expect
      .poll(
        async () =>
          (await state()).markers.filter(
            (m) => m.label === "Kick" && m.color === "#ef4444",
          ).length,
      )
      .toBeGreaterThan(0);
    await expect
      .poll(
        async () =>
          (await state()).markers.filter(
            (m) => m.label === "Snare" && m.color === "#ec4899",
          ).length,
      )
      .toBeGreaterThan(0);
    console.log(
      "PASS classified red kick and pink snare markers via assistant review",
    );
    await media.click();
    await expect
      .poll(
        async () =>
          (await state()).tracks.flatMap((t) => t.clips).filter((c) => c.link)
            .length,
      )
      .toBe(4);
    const clips = (await state()).tracks
      .filter((t) => t.kind === "visual")
      .flatMap((t) => t.clips);
    const position = { x: 25, y: 10 };
    await item(clips[0].id).click({ position });
    await item(clips[1].id).click({ position, modifiers: ["Control"] });
    await item(clips[1].id).click({ button: "right", position });
    await page
      .getByRole("menuitem", { name: /Unlink audio and video/ })
      .click();
    await expect
      .poll(
        async () =>
          (await state()).tracks.flatMap((t) => t.clips).filter((c) => c.link)
            .length,
      )
      .toBe(0);
    await page.keyboard.press("Control+z");
    await expect
      .poll(
        async () =>
          (await state()).tracks.flatMap((t) => t.clips).filter((c) => c.link)
            .length,
      )
      .toBe(4);
    console.log("PASS two pairs unlinked and restored with one undo");
    return;
  }
  for (const [recipe, prompt, kind] of [
    ["sync", "cut on kicks", "kick"],
    ["flash", "flash on snares", "snare"],
  ]) {
    const result = await invoke("director", {
      project: original,
      ids: [],
      recipe,
      strength: 0.65,
      stride: 1,
      half: false,
      prompt,
    });
    const song = result.project.tracks.find(
      (t) => t.kind === "audio" && t.clips.length,
    ).clips[0];
    const expected = song.beatMarks
      .filter((m) => m.kind === kind && m.frame >= 3 && m.frame <= 117)
      .map((m) => m.frame);
    const cuts = result.project.tracks
      .find((t) => t.kind === "visual" && t.clips.length)
      .clips.slice(1)
      .map((c) => c.start);
    assert.ok(expected.length);
    assert.deepEqual(cuts, expected);
    if (recipe === "flash")
      assert.equal(
        result.project.transitions.filter((t) => t.kind === "flash").length,
        expected.length,
      );
  }
  console.log(
    "PASS Director cuts on kicks and adds flashes on snares from a measured audio clip",
  );
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Control+z");
  await wait(680);
  assert.equal((await state()).tracks.flatMap((t) => t.clips).length, 0);
  await page
    .getByText("Director · Shot tools and recipes", { exact: true })
    .click();
  await page.getByLabel("Example video", { exact: true }).selectOption(a.id);
  await btn("Create Template from Example Video").click();
  await expect(page.locator("[data-slot]")).toHaveCount(4, { timeout: 12000 });
  await wait(500);
  const before = await state(),
    track = (p) => p.tracks.at(-1),
    slot = page.locator('[data-slot="1"]');
  assert.equal(track(before).clips[0].placeholder.index, 1);
  assert.ok(before.transitions.length);
  if (process.argv.includes("--dialogs")) {
    await btn("Save as Template (.mortar-template)").click();
    dialog("cuts.mortar-template");
    const saved = join(root, "cuts.mortar-template");
    await expect.poll(() => existsSync(saved)).toBe(true);
    const payload = await readFile(saved, "utf8");
    assert.ok(
      !payload.includes(a.id) &&
        !payload.includes(root) &&
        !payload.includes("rhythm.mp4"),
    );
    assert.deepEqual(
      JSON.parse(payload).slots.map((s) => s.start),
      [0, 30, 60, 90],
    );
    const opening = invoke("template_file", { plan: null });
    await wait(150);
    dialog("cuts.mortar-template");
    assert.deepEqual(await opening, JSON.parse(payload));
    console.log(
      "PASS saved and reopened media-free template using native dialogs",
    );
  }
  console.log("PASS local template analysis, placeholders and transitions");
  for (const [kind, color] of Object.entries({
    kick: "rgb(245, 197, 66)",
    snare: "rgb(77, 166, 255)",
    hat: "rgb(94, 234, 212)",
  })) {
    await page.getByLabel("Snap to percussion").selectOption(kind);
    const ticks = page.locator(".ticks [data-drum]");
    await expect(ticks.first()).toHaveCSS("background-color", color);
    assert.ok(
      (await ticks.evaluateAll((xs) => xs.map((x) => x.dataset.drum))).every(
        (v) => v === kind,
      ),
    );
  }
  await page.getByLabel("Snap to percussion").selectOption("all");
  console.log("PASS classified colors, ruler filtering, per-asset sidecar");
  await slot.scrollIntoViewIfNeeded();
  const drag = async (from, to) => {
    const a = await from.boundingBox(),
      b = await to.boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 14 });
    await expect(to).toHaveClass(/replace10/);
    await page.mouse.up();
  };
  await drag(media, slot);
  await expect(page.locator("[data-slot]")).toHaveCount(3);
  await wait(550);
  const after = await state(),
    c = track(after).clips[0];
  assert.equal(c.assetId, a.id);
  assert.equal(c.duration, 30);
  assert.deepEqual(after.transitions, before.transitions);
  assert.deepEqual(c.curves, track(before).clips[0].curves);
  console.log("PASS bin pointer drop to replace and preserve transitions");
  await page.locator('[data-clip-id="' + c.id + '"]').click();
  await btn("Clip panel")
    .click()
    .catch(() => {});
  if (!(await btn("Video").isVisible())) await btn("Clip panel").click();
  await btn("Video").click();
  const scrub = page.getByRole("slider", { name: "Scale", exact: true });
  const box = await scrub.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 26, box.y + 12, { steps: 10 });
  await page.mouse.up();
  await wait(480);
  assert.ok(track(await state()).clips[0].scale > 1);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("Control+z");
  await wait(480);
  assert.equal(track(await state()).clips[0].scale, 1);
  await page.keyboard.press("Control+y");
  await wait(450);
  assert.ok(track(await state()).clips[0].scale > 1);
  await btn("Reset Scale").click();
  await wait(460);
  assert.equal(track(await state()).clips[0].scale, 1);
  await scrub.locator("b").click();
  await page.getByLabel("Scale exact value").fill("117");
  await page.keyboard.press("Enter");
  await wait(480);
  assert.equal(track(await state()).clips[0].scale, 1.17);
  console.log("PASS single undo, redo, reset, typed scale");
  const gizmo = page.getByLabel("On-screen controls");
  await gizmo.selectOption("Transform");
  const gesture = async (name, x, y) => {
    const target = page.locator('[data-handle="' + name + '"]').last();
    await expect(target).toBeVisible();
    const r = await target.boundingBox();
    const a = r.x + r.width / 2,
      b = r.y + r.height / 2;
    await page.mouse.move(a, b);
    await page.mouse.down();
    await page.mouse.move(a + x, b + y, { steps: 8 });
    await page.mouse.up();
    await wait(440);
  };
  const exact = async (v) => {
    await scrub.locator("b").click();
    await page.getByLabel("Scale exact value").fill(String(100 * v));
    await page.keyboard.press("Enter");
    await wait(400);
  };
  await exact(0.65);
  await gesture("Scale bottom right", 22, 14);
  assert.ok(track(await state()).clips[0].scale > 0.65);
  await gesture("Rotate", 30, 5);
  assert.ok(track(await state()).clips[0].curves.rotation[0].value > 0);
  await gizmo.selectOption("Crop");
  await gesture("Crop left", 40, 0);
  assert.ok(track(await state()).clips[0].matte.left > 0.02);
  const monitor = page.getByLabel("Program preview");
  assert.ok((await monitor.getAttribute("data-gpu"))?.length);
  assert.ok(Number(await monitor.getAttribute("data-presented")) > 1);
  await page.screenshot({ path: join(root, "crop.png") });
  await gizmo.selectOption("");
  console.log("PASS native transform, rotation, crop and GPU presentation");
  await btn("Color").click();
  await page.getByLabel("Reference source").selectOption(c.id);
  await page.getByLabel("Frame in clip").fill("24");
  await btn("Match Reference Frame").click();
  await wait(1200);
  assert.equal(track(await state()).clips[0].look?.length, 64);
  await verifyGrade({
    page,
    btn,
    current: async () => track(await state()).clips[0],
  });
  await btn("A/B").click();
  await expect(page.getByLabel("Comparison wipe")).toBeVisible();
  await page.screenshot({ path: join(root, "matched.png") });
  console.log("PASS live desktop reference grade and compare controls", root);
  await btn("A/B").click();
  await page.getByLabel("Viewport zoom").selectOption("200");
  await page.evaluate(() => document.activeElement?.blur());
  const bounds = await monitor.boundingBox(),
    view = await page.locator(".viewport").boundingBox();
  const x = view.x + view.width / 2,
    y = view.y + view.height / 2;
  await page.mouse.move(x, y);
  await page.keyboard.down("Space");
  await page.mouse.down();
  await page.mouse.move(x + 32, y + 14, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Space");
  await wait(160);
  await expect(btn("Play")).toBeVisible();
  assert.ok(Math.abs((await monitor.boundingBox()).x - bounds.x - 32) < 1);
  console.log("PASS Space-drag pans without toggling playback");
  if (process.argv.includes("--dialogs")) {
    await page.getByLabel("Viewport zoom").selectOption("0");
    await page.getByLabel("Reference source").selectOption("");
    for (const ext of ["png", "jpg", "webp"]) {
      const ref = "reference." + ext;
      execFileSync(
        resolve(".tools/ffmpeg.exe"),
        [
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "testsrc2=size=384x216",
          "-frames:v",
          "1",
          join(root, ref),
        ],
        { windowsHide: true },
      );
      const current = track(await state()).clips[0];
      await btn("Match Reference Image").click();
      dialog(ref);
      await expect
        .poll(async () => track(await state()).clips[0].look, {
          timeout: 10000,
        })
        .not.toEqual(current.look);
      const matched = track(await state()).clips[0];
      assert.equal(matched.look.length, 64);
      assert.equal(matched.wheels.length, 3);
      if (ext === "png") {
        await btn("Export as .cube LUT").click();
        dialog("match.cube");
        await expect
          .poll(() => existsSync(join(root, "match.cube")))
          .toBe(true);
        const cube = (await readFile(join(root, "match.cube"), "utf8"))
          .trim()
          .split(/\r?\n/);
        assert.equal(cube[0], "LUT_3D_SIZE 17");
        assert.equal(cube.length, 3 + 17 ** 3);
        assert.ok(
          cube
            .slice(3)
            .every((s) =>
              s
                .split(" ")
                .every((v) => Number.isFinite(+v) && +v >= 0 && +v <= 1),
            ),
        );
      }
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press("Control+z");
      await expect
        .poll(async () => track(await state()).clips[0].look)
        .toEqual(current.look);
      console.log("PASS photo grade and single undo", ext);
      if (ext === "png" && process.argv.includes("--live-grade")) {
        const localUrl = process.env.MORTAR_QA_GEMINI_URL;
        assert.match(localUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1beta$/);
        await invoke("set_settings", {
          settings: {
            provider: "local",
            localUrl,
            visionModel: "gemini-3.1-flash-lite",
            model: "local",
            speech: "local",
            speechModel: "tiny.en",
            keys: {},
            managed: false,
            thinkingBudget: -1,
          },
        });
        await btn("Video").click();
        await btn("Color").click();
        await page.getByLabel("AI Refine Grade").check();
        await btn("Match Reference Image").click();
        dialog(ref);
        const selected = async () => track(await state()).clips[0];
        await expect
          .poll(async () => (await selected()).look, { timeout: 90000 })
          .toEqual(matched.look);
        const live = await selected();
        assert.notDeepEqual(
          [
            live.exposure,
            live.temperature,
            live.contrast,
            live.saturation,
            live.wheels,
          ],
          [
            matched.exposure,
            matched.temperature,
            matched.contrast,
            matched.saturation,
            matched.wheels,
          ],
          "Live response did not change the offline grade",
        );
        await btn("Export as .cube LUT").click();
        dialog("refined.cube");
        await expect
          .poll(() => existsSync(join(root, "refined.cube")))
          .toBe(true);
        const parse = async (name) =>
          (await readFile(join(root, name), "utf8"))
            .trim()
            .split(/\r?\n/)
            .slice(3)
            .map((line) => line.split(" ").map(Number));
        const lab = (rgb) => {
          const [r, g, b] = rgb.map((v) =>
            v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
          );
          const [x, y, z] = [
            (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047,
            0.2126729 * r + 0.7151522 * g + 0.072175 * b,
            (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883,
          ].map((n) =>
            n > 216 / 24389 ? Math.cbrt(n) : (n * 841) / 108 + 4 / 29,
          );
          return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
        };
        const before = (await parse("match.cube")).map(lab),
          after = (await parse("refined.cube")).map(lab);
        assert.equal(after.length, 17 ** 3);
        const delta =
          before.reduce(
            (a, v, i) => a + Math.hypot(...v.map((x, j) => x - after[i][j])),
            0,
          ) / before.length;
        assert.ok(delta > 0.001 && Number.isFinite(delta));
        await page.evaluate(() => document.activeElement?.blur());
        await page.keyboard.press("Control+z");
        await expect.poll(selected).toEqual(current);
        console.log(
          "PASS live reference photo, one undo, cube entries",
          after.length,
          "mean CIE76 change",
          delta.toFixed(4),
        );
        return;
      }
    }
    console.log("PASS 4913 LUT entries, PNG, JPEG and WebP via native pickers");
    await (
      await import("./playback-native.mjs")
    ).playback({ root, invoke, page });
  }
}
