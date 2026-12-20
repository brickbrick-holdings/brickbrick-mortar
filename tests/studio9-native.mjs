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
  const library = page.locator(".library3");
  const toggle = btn("Toggle media bin");
  await expect(library).toBeVisible();
  // All native project file commands set fileBusy before invoking the picker.
  const fileCommands = await btn("Save project").evaluateHandle((save) => {
    const state = { calls: 0 };
    const watcher = new MutationObserver(() => state.calls++);
    watcher.observe(save, { attributeFilter: ["disabled"] });
    return { state, watcher };
  });
  await toggle.click();
  await expect(library).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(library).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  assert.equal(
    await fileCommands.evaluate(({ state, watcher }) => {
      watcher.disconnect();
      return state.calls;
    }),
    0,
    "Media bin opened a native file command",
  );
  await fileCommands.dispose();
  console.log("PASS media bin hides and restores without a file command");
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
      const colors = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        const luminance = (key) => {
          const rgb = style.getPropertyValue(key).trim().slice(1).match(/../g);
          return rgb.reduce((v, c, i) => {
            const n = parseInt(c, 16) / 255;
            return (
              v +
              [0.2126, 0.7152, 0.0722][i] *
                (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
            );
          }, 0);
        };
        return ["--ink", "--muted", "--sel"].flatMap((fg) =>
          ["--bg", "--panel", "--well"].map((bg) => {
            const a = luminance(fg),
              b = luminance(bg);
            return [fg, bg, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)];
          }),
        );
      });
      for (const [fg, bg, ratio] of colors)
        assert.ok(
          ratio >= 4.5,
          info.theme + " " + fg + " on " + bg + " " + ratio,
        );
      assert.deepEqual(
        await page.evaluate(() =>
          [
            document.documentElement,
            document.body,
            document.querySelector("#root"),
          ].map((e) => e.scrollWidth - innerWidth),
        ),
        [0, 0, 0],
      );
      const underlines = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".modes9 button,.dock9 nav button,.scopes9 button,.chips3 button,.project-tabs button,.toolset button"))
          .filter((el) => {
            const s=getComputedStyle(el);
            return s.textDecorationLine.includes("underline") || /0px -[1-3]px 0px/.test(s.boxShadow);
          }).map(el=>el.textContent)
      );
      assert.deepEqual(underlines,[]);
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
  if (process.argv.includes("--perf")) {
    await wait(650);
    const { project, revision } = await invoke("load_project");
    const clips = project.tracks.flatMap((t) => t.clips);
    const template = clips.find((c) => c.assetId && !c.compound && c.link);
    assert(template);
    project.tracks = Array.from({ length: 10 }, (_, t) => ({
      id: "lane-" + t,
      kind: t < 5 ? "visual" : "audio",
      muted: t !== 0 && t !== 5,
      locked: false,
      solo: false,
      clips: Array.from({ length: 50 }, (_, i) => ({
        ...template,
        id: "bench-" + t + "-" + i,
        start: 90 * i,
        duration: 90,
        sourceIn: 0,
        link: null,
        matte: undefined,
        curves: {},
        markers: [],
        keys: [],
        beats: [],
      })),
    }));
    project.transitions = [];
    await invoke("save_project", { project, revision });
    await page.addInitScript(() => {
      window.commits = 0;
      window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true,
        inject: () => 1,
        onCommitFiberRoot: () => window.commits++,
        onCommitFiberUnmount: () => {},
        onPostCommitFiberRoot: () => {},
      };
    });
    await page.reload();
    await expect(page.getByLabel("Program preview")).toBeVisible();
    await wait(1200);
    const commits = () => page.evaluate(() => window.commits);
    assert((await commits()) > 0, "React commit hook did not initialize");
    await btn("Play").click();
    await wait(600);
    const start = await commits();
    const frame = await page.locator(".tc9").first().innerText();
    await wait(1200);
    const finished = await commits();
    assert.notEqual(await page.locator(".tc9").first().innerText(), frame);
    await btn("Pause").click();
    console.log("Dense sequence playback commits", finished - start);
    await wait(600);
    const perf = await page.evaluate(async () => {
      const el = document.querySelector(".nle-scroll"),
        timeline = document.querySelector(".nle-content");
      const x = el.clientWidth * 0.4;
      const tick = () => new Promise((r) => requestAnimationFrame(r));
      const scale = () => parseFloat(timeline.style.width) - 144;
      const cursor = document.querySelector(".playhead3");
      const head = () =>
        cursor.getBoundingClientRect().left -
        timeline.getBoundingClientRect().left -
        144;
      const frameFraction = head() / scale();
      const measure = async (deltaY) => {
        const before = performance.now(),
          at = (x + el.scrollLeft) / scale();
        el.dispatchEvent(
          new WheelEvent("wheel", {
            clientX: el.getBoundingClientRect().left + 144 + x,
            deltaY,
            altKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
        const handler = performance.now() - before;
        await tick();
        const elapsed = performance.now() - before;
        await tick();
        return {
          elapsed,
          handler,
          headError: Math.abs(head() - frameFraction * scale()),
          drift: Math.abs(at * scale() - el.scrollLeft - x),
        };
      };
      const idle = [];
      for (let i = 0; i < 10; i++) {
        const start = performance.now();
        await tick();
        idle.push(performance.now() - start);
      }
      const initial = document.querySelectorAll(".nle-clip").length;
      const jump = await measure(-1090);
      const zoomed = document.querySelectorAll(".nle-clip").length;
      const a = [];
      for (let i = 0; i < 20; i++) a.push(await measure(i % 2 ? -80 : 80));
      const widestTile = Math.max(
        ...Array.from(
          document.querySelectorAll(".track-window"),
          (tile) => tile.offsetWidth,
        ),
      );
      const tileLimit = el.clientWidth + 528;
      const times = a.map((v) => v.elapsed).sort((a, b) => a - b);
      return {
        jump,
        idleMaxMs: Math.max(...idle),
        maxHandlerMs: Math.max(...a.map((v) => v.handler)),
        slowFrames: a.flatMap((v, i) =>
          v.elapsed > 16.6 ? [[i, Math.round(v.elapsed * 10) / 10]] : [],
        ),
        initial,
        zoomed,
        widestTile,
        tileLimit,
        medianMs: times[10],
        maxMs: times.at(-1),
        maxDriftPx: Math.max(...a.map((v) => v.drift)),
        maxPlayheadErrorPx: Math.max(...a.map((v) => v.headError)),
      };
    });
    console.log("Dense sequence measurements", JSON.stringify(perf));
    const waveforms = await page.evaluate(() => {
      const lanes = [...document.querySelectorAll(".nle-lane")].filter((lane) =>
        lane.querySelector(".nle-clip.sound"),
      );
      return lanes.map((lane) => {
        const canvases = lane.querySelectorAll("canvas.waveform");
        const canvas = canvases[0];
        const ctx = canvas.getContext("2d");
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const reds = new Set();
        for (let i = 0; i < pixels.length; i += 4)
          if (pixels[i + 3] === 255) reds.add(pixels[i]);
        return {
          count: canvases.length,
          signal: reds.size,
          width: canvas.offsetWidth,
        };
      });
    });
    assert.equal(waveforms.length, 5);
    for (const lane of waveforms) {
      assert.equal(lane.count, 1);
      assert(
        lane.signal >= 3 && lane.width <= perf.tileLimit,
        "Expected a bounded lane with visible peak and RMS data",
      );
    }
    console.log(
      "PASS repeated audio renders peak and RMS data in five bounded canvases",
    );
    // After the wheel stream, full-resolution canvases replace the temporarily scaled view.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            Array.from(
              document.querySelectorAll(".track-window, .lane-paint"),
            ).filter((el) => el.style.transform).length,
        ),
      )
      .toBe(0);
    assert.equal(finished - start, 0);
    assert.equal(perf.initial, 500);
    assert(perf.zoomed < 100);
    assert(perf.widestTile > 0 && perf.widestTile <= perf.tileLimit);
    assert(
      perf.maxPlayheadErrorPx < 0.5,
      "Playhead moved off the current frame",
    );
    assert(
      perf.maxMs <= 16.6 && perf.maxDriftPx === 0,
      "Dense timeline frame or position gate failed",
    );
  }
}
